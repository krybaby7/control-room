import {randomUUID} from 'node:crypto';
import {lstat,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {validateProjectSyncObservation,validateProjectSyncState} from '../shared/project-sync.mjs';
import {readProjectSyncGit} from './project-sync-git.mjs';
import {createProjectSessionIndex} from './project-sync-sessions.mjs';

const SCAN_MS=30_000;
const RECHECK_MS=120_000;
const RECORD_BYTES=512_000;
const unavailableSources=()=>['codex','claude'].map(provider=>({provider,status:'unavailable',sessions:[]}));
const unavailableGit=()=>({
 local:{branch:null,head:null,dirty:null},worktrees:[],
 github:{status:'unavailable',repository:null,branchHead:null,defaultBranch:null,defaultHead:null,relationship:'unknown',integration:'unknown'},
});
function checkpointChanged(next,previous){
 if(!previous)return true;
 const before=new Map(previous.folders.flatMap(folder=>folder.sources.flatMap(source=>source.sessions.map(session=>[
  folder.key+'/'+source.provider+'/'+session.id,session.lastCheckpointAt,
 ]))));
 return next.folders.some(folder=>folder.sources.some(source=>source.sessions.some(session=>session.lastCheckpointAt!==null&&
  session.lastCheckpointAt>(before.get(folder.key+'/'+source.provider+'/'+session.id)??''))));
}

export function createProjectSyncRuntime({stateDirectory,send,signal,now=Date.now,observe=readProjectSyncGit,
 index=createProjectSessionIndex({stateDirectory}),onBriefingCheck=()=>{}}){
 const path=join(stateDirectory,'project-sync-outbox.json');
 const pending=new Map(),confirmed=new Map(),gitCache=new Map();
 let initialized=false,lastScan=-Infinity,work=null;

 async function loadOutbox(){
  if(initialized)return;
  try{
   const file=await lstat(path);
   if(!file.isFile()||file.isSymbolicLink()||file.nlink!==1||file.size>RECORD_BYTES)throw new Error('Invalid project sync outbox.');
   const rows=JSON.parse(await readFile(path,'utf8'));
   if(!Array.isArray(rows)||rows.length>16)throw new Error('Invalid project sync outbox.');
   for(const row of rows){
    if(row?.action!=='sync-observation'||typeof row.requestId!=='string'||typeof row.notify!=='boolean')throw new Error('Invalid project sync delivery.');
    const {projectId,folders}=validateProjectSyncObservation(row.observation);
    validateProjectSyncState({targets:[{projectId,requestId:row.requestId,repositoryKeys:folders.map(folder=>folder.key)}],observations:[]});
    pending.set(projectId,row);
   }
  }catch(error){
   if(error.code!=='ENOENT'){pending.clear();throw error;}
  }
  initialized=true;
 }

 async function saveOutbox(){
  const value=JSON.stringify([...pending.values()]);
  if(Buffer.byteLength(value)>RECORD_BYTES)throw new Error('Project sync outbox exceeds its capacity.');
  const temp=path+'.'+randomUUID()+'.tmp';
  await writeFile(temp,value,{flag:'wx',mode:0o600});
  try{await rename(temp,path);}finally{await rm(temp,{force:true});}
 }

 async function sendPending(){
  for(const [key,row] of pending){
   signal?.throwIfAborted();
   const {notify,...outbound}=row;
   try{
    const answer=await send(outbound);
    if(answer?.ok!==true)continue;
   }catch(error){
    if(signal?.aborted)throw error;
    // Reconcile a changed grant on the next poll and preserve every unacknowledged delivery.
    continue;
   }
   confirmed.set(key,row);
   pending.delete(key);
   // Complete the durable outbox cleanup only after acknowledgement.
   try{await saveOutbox();}catch(error){pending.set(key,row);throw error;}
   if(notify)onBriefingCheck(key);
  }
 }

 async function checkGit(repositories){
  for(let i=0;i<repositories.length;i+=3){
   await Promise.all(repositories.slice(i,i+3).map(async repository=>{
    let observed;
    try{observed=await observe(repository,{signal});}
    catch(error){if(signal?.aborted)throw error;observed=unavailableGit();}
    gitCache.set(repository.key,{...observed,at:now()});
   }));
  }
 }

 async function run(rawTargets,registered){
  const {targets}=validateProjectSyncState({targets:rawTargets??[],observations:[]});
  if(!targets.length&&!initialized)return;
  await loadOutbox();
  const authorized=new Map(targets.map(target=>[target.projectId,target]));
  let changed=false;
  for(const [id,row] of pending)if(authorized.get(id)?.requestId!==row.requestId){pending.delete(id);changed=true;}
  if(changed)await saveOutbox();
  for(const [id,row] of confirmed)if(authorized.get(id)?.requestId!==row.requestId)confirmed.delete(id);
  await sendPending();
  const at=now();
  const due=targets.filter(target=>!pending.has(target.projectId));
  const explicit=due.some(target=>!confirmed.has(target.projectId));
  if(!due.length||!explicit&&at-lastScan<SCAN_MS)return;
  lastScan=at;

  const needed=new Set(due.flatMap(target=>target.repositoryKeys));
  const local=registered.filter(repository=>needed.has(repository.key));
  const lookup=new Map(local.map(repository=>[repository.key,repository]));
  for(const key of gitCache.keys())if(!needed.has(key))gitCache.delete(key);
  const manualKeys=new Set(due.filter(target=>!confirmed.has(target.projectId)).flatMap(target=>target.repositoryKeys));
  await checkGit(local.filter(repository=>manualKeys.has(repository.key)||at-(gitCache.get(repository.key)?.at??-Infinity)>=RECHECK_MS));
  const sessions=await index.scan(local.map(repository=>({...repository,worktrees:gitCache.get(repository.key)?.worktrees??[]})),{signal});
  const foldersFor=target=>target.repositoryKeys.map(key=>{
   const repository=lookup.get(key);
   const git=gitCache.get(key)??unavailableGit();
   return {key,name:repository?.name??'Unavailable folder',local:git.local,github:git.github,sources:sessions.get(key)??unavailableSources()};
  });
  const newWork=due.filter(target=>{
   const prior=confirmed.get(target.projectId)?.observation;
   return prior&&JSON.stringify(foldersFor(target))!==JSON.stringify(prior.folders);
  });
  const changedKeys=new Set(newWork.flatMap(target=>target.repositoryKeys));
  await checkGit(local.filter(repository=>changedKeys.has(repository.key)&&at-(gitCache.get(repository.key)?.at??-Infinity)>SCAN_MS));
  const staged=[];
  for(const target of due){
   const prior=confirmed.get(target.projectId)?.observation;
   const folders=foldersFor(target);
   if(prior&&at-Date.parse(prior.checkedAt)<RECHECK_MS&&JSON.stringify(folders)===JSON.stringify(prior.folders))continue;
   const observation=validateProjectSyncObservation({projectId:target.projectId,checkedAt:new Date(now()).toISOString(),folders});
   staged.push([target.projectId,{action:'sync-observation',requestId:target.requestId,observation,notify:checkpointChanged(observation,prior)}]);
  }
  if(staged.length){
   for(const [key,row] of staged)pending.set(key,row);
   try{await saveOutbox();}catch(error){for(const [key] of staged)pending.delete(key);throw error;}
   await sendPending();
  }
 }

 return {
  update(targets,repositories){
   if(!work&&!signal?.aborted)work=run(targets,repositories).finally(()=>{work=null;});
   return work??Promise.resolve();
  },
  latest(projectId){return confirmed.get(projectId)?.observation??null;},
  async close(){await Promise.allSettled([work]);},
 };
}
