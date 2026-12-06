const ID=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u;
const KEY=/^[a-zA-Z0-9_-]{1,128}$/u;
const SHA=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const GITHUB=/^github\.com\/[a-zA-Z0-9_-]{1,100}\/[a-zA-Z0-9_.-]{1,100}$/u;
const TIMESTAMP=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u;
export const PROJECT_SYNC_PROTOCOL=2;
export const PROJECT_SYNC_FRESHNESS_MS=5*60_000;

function invalid(){throw new Error('Invalid project sync observation.');}
function exact(value,keys){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||keys.some(key=>!Object.hasOwn(value,key)))invalid();
}
function text(value,max,pattern){
 if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x1f\x7f]/u.test(value)||pattern&&!pattern.test(value))invalid();
}
const optionalText=(value,max,pattern)=>{if(value!==null)text(value,max,pattern);};
function time(value){
 text(value,24,TIMESTAMP);
 if(!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value)invalid();
}
function choice(value,options){if(!options.includes(value))invalid();}
function list(value,min,max){if(!Array.isArray(value)||value.length<min||value.length>max)invalid();}
function unique(values){if(new Set(values).size!==values.length)invalid();}

export function validateProjectSyncObservation(value){
 exact(value,['projectId','checkedAt','folders']);
 text(value.projectId,128,ID);
 time(value.checkedAt);
 list(value.folders,1,4);
 for(const folder of value.folders){
  exact(folder,['key','name','local','github','sources']);
  text(folder.key,128,KEY);
  text(folder.name,100);
  if(/[\\/:]/u.test(folder.name))invalid();
  const {local,github,sources}=folder;
  exact(local,['branch','head','dirty']);
  optionalText(local.branch,200);
  optionalText(local.head,64,SHA);
  choice(local.dirty,[true,false,null]);
  exact(github,['status','repository','branchHead','defaultBranch','defaultHead','relationship','integration']);
  choice(github.status,['current','unavailable','not-github','no-remote']);
  optionalText(github.repository,215,GITHUB);
  optionalText(github.branchHead,64,SHA);
  optionalText(github.defaultBranch,200);
  optionalText(github.defaultHead,64,SHA);
  choice(github.relationship,['same','ahead','behind','diverged','unpublished','detached','different','unknown']);
  choice(github.integration,['at-default','included','not-included','unknown']);
  if(github.status==='current'&&github.repository===null)invalid();
  if(github.status!=='current'&&(github.relationship!=='unknown'||github.integration!=='unknown'))invalid();
  if(github.relationship==='same'&&(!local.head||local.head!==github.branchHead))invalid();
  if(github.integration==='at-default'&&(!local.head||local.head!==github.defaultHead))invalid();
  list(sources,2,2);
  for(const source of sources){
   exact(source,['provider','status','sessions']);
   choice(source.provider,['codex','claude']);
   choice(source.status,['available','partial','unavailable']);
   list(source.sessions,0,8);
   for(const session of source.sessions){
    exact(session,['id','updatedAt','branch','commit','lastCheckpointAt']);
    text(session.id,128,KEY);
    time(session.updatedAt);
    optionalText(session.branch,200);
    optionalText(session.commit,64,SHA);
    if(session.lastCheckpointAt!==null){time(session.lastCheckpointAt);if(session.lastCheckpointAt>session.updatedAt)invalid();}
   }
   unique(source.sessions.map(session=>session.id));
  }
  unique(sources.map(source=>source.provider));
 }
 unique(value.folders.map(folder=>folder.key));
 return structuredClone(value);
}

export function validateProjectSyncState(value){
 exact(value,['targets','observations']);
 list(value.targets,0,16);
 list(value.observations,0,16);
 for(const target of value.targets){
  exact(target,['projectId','repositoryKeys','requestId']);
  text(target.projectId,128,ID);
  text(target.requestId,36,UUID);
  list(target.repositoryKeys,1,4);
  for(const key of target.repositoryKeys)text(key,128,KEY);
  unique(target.repositoryKeys);
 }
 for(const entry of value.observations){
  const {requestId,receivedAt,...observation}=entry??{};
  text(requestId,36,UUID);
  time(receivedAt);
  validateProjectSyncObservation(observation);
 }
 unique(value.targets.map(target=>target.projectId));
 unique(value.observations.map(entry=>entry.projectId));
 return structuredClone(value);
}

export function sameSyncFolders(left,right){
 return Boolean(left&&right&&left.length===right.length&&left.every((key,index)=>key===right[index]));
}
