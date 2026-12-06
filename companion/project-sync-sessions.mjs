/** Bounded, local-only desktop session metadata. Provider files remain authoritative.
 * No transcript text, credentials, model invocation or repository commands are used.
 * Changed files are reread (bounded head/tail); unchanged files reuse metadata only.
 */
import {lstat,realpath,opendir,open,mkdir,writeFile,rename} from 'node:fs/promises';
import {constants} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
const WINDOW=128*1024,MAX_FILES=512,MAX_ENTRIES=4096,MAX_BYTES=8*1024*1024,MAX_LINE=65536;
const LIMIT=Symbol('scan-limit');
const REFRESH_LIMIT=Symbol('recent-refresh-limit');
const digest=value=>createHash('sha256').update(value).digest('hex');
const normalized=value=>process.platform==='win32'?path.resolve(value).replaceAll('\\','/').toLowerCase():path.resolve(value);
const safeId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(value)?value:null;
const bounded=value=>typeof value==='string'&&value.length>0&&value.length<=200&&!/[\x00-\x1f\x7f]/u.test(value)?value:null;
const commitValue=value=>typeof value==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value)?value:null;
const iso=value=>{if(typeof value!=='string'||value.length>64)return null;const n=Date.parse(value);return Number.isFinite(n)?new Date(n).toISOString():null;};
const latest=(a,b)=>!a?b:!b?a:a>b?a:b;
const signature=st=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join(':');
async function directory(input,check){
 check();if(typeof input!=='string'||!path.isAbsolute(input)||input.startsWith('\\\\')||input.includes('\0'))throw new Error('Unsafe directory');
 const absolute=path.resolve(input);let current=path.parse(absolute).root;
 for(const part of absolute.slice(current.length).split(path.sep).filter(Boolean)){check();current=path.join(current,part);const st=await lstat(current);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('Linked directory');}
 if(normalized(await realpath(absolute))!==normalized(absolute))throw new Error('Noncanonical directory');return absolute;
}
async function safeFile(root,file,check){
 await directory(path.dirname(file),check);const relative=path.relative(root,file);
 if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('Outside history root');
 const st=await lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('Linked file');return st;
}
function parseMetadata(provider,lines,fallbackTime,fileKey,folders){
 let partial=false,known=false,excluded=false,folder=null,observedCwd=null,fallbackId=fileKey,id=null,branch=null,commit=null,updatedAt=null,explicit=null,final=null;
 for(const line of lines){
  if(!line.trim())continue;if(Buffer.byteLength(line)>MAX_LINE){partial=true;continue;}
  let row;try{row=JSON.parse(line);}catch{partial=true;continue;}
  if(!row||typeof row!=='object'||Array.isArray(row)){partial=true;continue;}
  const p=provider==='codex'?(row.payload??{}):row;
  if(provider==='codex'){
   if(!['session_meta','event_msg','response_item','turn_context','compacted'].includes(row.type)){partial=true;continue;}
   known=true;
   if(row.type==='session_meta'){
    // Persisted owner execs are eligible; companion runners are ephemeral and
    // use an unregistered temporary cwd. Internal subagent work stays excluded.
    if((typeof p.source==='object'&&p.source!==null)||p.source==='subagent'||p.ephemeral===true||p.agent_path){excluded=true;continue;}
    if(typeof p.cwd==='string'&&path.isAbsolute(p.cwd)){const cwd=normalized(p.cwd);if(observedCwd&&observedCwd!==cwd)excluded=true;observedCwd=cwd;const candidate=folders.get(cwd);if(folder&&folder!==candidate)excluded=true;folder=candidate??null;}
    if(typeof p.id==='string'&&p.id.length<=4096)fallbackId=digest(p.id);id=safeId(p.id)??id;branch=bounded(p.git?.branch);commit=commitValue(p.git?.commit_hash);
    if((p.git?.branch!=null&&branch===null)||(p.git?.commit_hash!=null&&commit===null))partial=true;
   }
   const timestamp=iso(row.timestamp);updatedAt=latest(updatedAt,timestamp);
   if(row.type==='event_msg'&&['task_complete','turn_complete','turn_completed','task_completed'].includes(p.type))explicit=latest(explicit,timestamp);
   if(row.type==='response_item'&&p.type==='message'&&p.role==='assistant'&&['final','final_answer'].includes(p.phase))final=latest(final,timestamp);
  }else{
   if(!['user','assistant','system','progress','summary','file-history-snapshot','queue-operation','last-prompt'].includes(row.type)){partial=true;continue;}
   known=true;if(row.isSidechain===true||row.agentId){excluded=true;continue;}
   if(typeof row.cwd==='string'&&path.isAbsolute(row.cwd)){
    const cwd=normalized(row.cwd);if(observedCwd&&observedCwd!==cwd)excluded=true;observedCwd=cwd;const candidate=folders.get(cwd);if(folder&&folder!==candidate)excluded=true;folder=candidate??null;
   }
   if(row.sessionId){if(typeof row.sessionId==='string'&&row.sessionId.length<=4096)fallbackId=digest(row.sessionId);const next=safeId(row.sessionId);if(id&&next&&id!==next)excluded=true;id=next??id;}
   if(row.gitBranch!=null&&!bounded(row.gitBranch))partial=true;
   branch=bounded(row.gitBranch)??branch;const timestamp=iso(row.timestamp);updatedAt=latest(updatedAt,timestamp);
   if(row.type==='system'&&['turn_complete','stop','turn_completed','stop_hook_summary'].includes(row.subtype))explicit=latest(explicit,timestamp);
   if(row.type==='assistant'&&row.message?.role==='assistant'&&['end_turn','stop_sequence'].includes(row.message.stop_reason??row.stop_reason))final=latest(final,timestamp);
  }
 }
 if(!known)partial=true;
 return {partial,entry:folder&&!excluded?{folder,session:{id:id??('session-'+fallbackId.slice(0,32)),updatedAt:updatedAt??fallbackTime,branch,commit,lastCheckpointAt:explicit??final}}:null};
}
function validCache(value){
 if(!value||value.version!==1||typeof value.scope!=='string'||!value.files||typeof value.files!=='object')return null;
 const result={version:1,scope:value.scope,files:{}};
 for(const [key,item] of Object.entries(value.files).slice(0,MAX_FILES*2)){
  if(!/^[a-f0-9]{64}$/u.test(key)||typeof item?.signature!=='string'||item.signature.length>200||typeof item.partial!=='boolean')continue;
  const e=item.entry,s=e?.session;
  if(e&&(!/^[a-f0-9]{64}$/u.test(e.folder)||!safeId(s?.id)||!iso(s?.updatedAt)||(s.branch!==null&&!bounded(s.branch))||(s.commit!==null&&!commitValue(s.commit))||(s.lastCheckpointAt!==null&&!iso(s.lastCheckpointAt))))continue;
  result.files[key]={signature:item.signature,partial:item.partial,entry:e?{folder:e.folder,session:{id:s.id,updatedAt:s.updatedAt,branch:s.branch,commit:s.commit,lastCheckpointAt:s.lastCheckpointAt}}:null};
 }
 return result;
}
// Keep the iterator at the actual directory position between bounded scans.
// Progress yields count enumeration work without replaying an ever-growing
// prefix. Batches favor recent files and descending date-directory names.
async function* discoverHistories(roots,depth){
 async function* walk(root,current,remaining){
  await directory(current,()=>{});const handle=await opendir(current);let batch=[];
  async function* emit(){
   batch.sort((a,b)=>Number(b.item.isDirectory())-Number(a.item.isDirectory())||(a.item.isDirectory()?b.item.name.localeCompare(a.item.name):b.modified-a.modified||b.item.name.localeCompare(a.item.name)));
   for(const {item,file} of batch){
    if(item.isSymbolicLink()){yield {kind:'unsafe'};continue;}
    if(item.isDirectory()){if(remaining>0)yield* walk(root,file,remaining-1);continue;}
    if(item.name.endsWith('.jsonl'))yield {kind:'file',root,file};
   }
  }
  for await(const item of handle){const file=path.join(current,item.name);let modified=0;
   if(item.isFile()&&item.name.endsWith('.jsonl'))try{modified=(await lstat(file)).mtimeMs;}catch{/* Read stage reports unavailable candidates. */}
   batch.push({item,file,modified});yield {kind:'entry'};
   if(batch.length===MAX_ENTRIES){yield* emit();batch=[];}
  }
  yield* emit();
 }
 for(const root of roots)yield* walk(root,root,depth);
}
export function createProjectSessionIndex({stateDirectory,codexHome=process.env.CODEX_HOME??path.join(homedir(),'.codex'),claudeHome=process.env.CLAUDE_CONFIG_DIR??path.join(homedir(),'.claude'),now=()=>Date.now(),monotonicNow=()=>performance.now()}={}){
 let cache=null;const discoveries=new Map();
 return {async scan(repositories,{signal}={}){
  signal?.throwIfAborted();let deadline=monotonicNow()+5000;
  const check=()=>{signal?.throwIfAborted();if(monotonicNow()>deadline)throw LIMIT;};
  const folders=new Map(),owners=new Map(),output=new Map();let invalidRoots=false;
  for(const repo of repositories.slice(0,128)){
   output.set(repo.key,['codex','claude'].map(provider=>({provider,status:'unavailable',sessions:[]})));
   for(const input of [repo.root,...(Array.isArray(repo.worktrees)?repo.worktrees.slice(0,32):[])])try{
    const root=await directory(input,check),key=normalized(root),token=digest(key);
    // Ambiguous mappings fail closed instead of leaking a session to two projects.
    if(folders.has(key)&&owners.get(token)!==repo.key){folders.set(key,null);owners.delete(token);invalidRoots=true;}else if(!folders.has(key)){folders.set(key,token);owners.set(token,repo.key);}
   }catch(error){if(signal?.aborted)throw error;invalidRoots=true;}
  }
  const scope=digest(JSON.stringify([[...folders],normalized(codexHome),normalized(claudeHome)]));
  let stateRoot=null;
  if(stateDirectory)try{
   await mkdir(stateDirectory,{recursive:true,mode:0o700});stateRoot=await directory(path.resolve(stateDirectory),check);
   if(!cache){const file=path.join(stateRoot,'project-session-index.json');const st=await safeFile(stateRoot,file,check);if(st.size<=1024*1024){
    const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));try{
     const opened=await handle.stat();if(opened.nlink!==1||signature(opened)!==signature(st))throw new Error('Metadata changed');
     const buffer=Buffer.alloc(st.size);let offset=0;while(offset<buffer.length){check();const read=await handle.read(buffer,offset,buffer.length-offset,offset);if(!read.bytesRead)throw new Error('Metadata changed');offset+=read.bytesRead;}
     if(signature(await handle.stat())!==signature(st)||signature(await safeFile(stateRoot,file,check))!==signature(st))throw new Error('Metadata changed');
     cache=validCache(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer)));
    }finally{await handle.close();}
   }}
  }catch(error){if(signal?.aborted)throw error;}
  if(cache?.scope!==scope)cache={version:1,scope,files:{}};
  const next={version:1,scope,files:{}};
  for(const [provider,home] of [['codex',codexHome],['claude',claudeHome]]){
   // Each provider gets a complete budget, including its own wall-clock deadline.
   deadline=monotonicNow()+5000;const refreshDeadline=monotonicNow()+2500,seenFiles=new Set();let entries=0,files=0,bytes=0;
   let partial=invalidRoots,available=false;const collected=[];
   const readHistory=async(root,file,{refresh=false}={})=>{
     if(seenFiles.has(file))return;
     check();if(refresh&&(files>=MAX_FILES/2||monotonicNow()>refreshDeadline))throw REFRESH_LIMIT;
     if(++files>MAX_FILES)throw LIMIT;
     try{
      const before=await safeFile(root,file,check),key=digest(provider+'\0'+file),stamp=signature(before),cached=cache.files[key];let parsed;
      if(cached?.signature===stamp)parsed=cached;
      else{
       const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
       try{
        if(signature(await handle.stat())!==stamp)throw new Error('History changed');
        const windows=[[0,Math.min(before.size,WINDOW)]];if(before.size>WINDOW)windows.push([Math.max(WINDOW,before.size-WINDOW),Math.min(WINDOW,before.size-WINDOW)]);
        const lines=[];let clipped=before.size>2*WINDOW;
        for(const [start,length] of windows){check();if(bytes+length>(refresh?MAX_BYTES/2:MAX_BYTES))throw refresh?REFRESH_LIMIT:LIMIT;bytes+=length;const buffer=Buffer.alloc(length);let offset=0;
         while(offset<length){check();const read=await handle.read(buffer,offset,length-offset,start+offset);if(!read.bytesRead)throw new Error('History changed');offset+=read.bytesRead;}
         let first=0,end=buffer.length;if(start>0){const newline=buffer.indexOf(10);first=newline<0?end:newline+1;}
         if(buffer.length&&buffer.at(-1)!==10){const newline=buffer.lastIndexOf(10);end=newline<first?first:newline+1;clipped=true;}
         lines.push(...new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(first,end)).split('\n'));
        }
        const fallback=iso(new Date(before.mtimeMs).toISOString())??new Date(typeof now==='function'?now():now).toISOString();
        parsed=parseMetadata(provider,lines,fallback,key,folders);parsed.partial||=clipped;
        if(signature(await handle.stat())!==stamp||signature(await safeFile(root,file,check))!==stamp)throw new Error('History changed');
       }finally{await handle.close();}
      }
      next.files[key]={signature:stamp,partial:parsed.partial,entry:parsed.entry};seenFiles.add(file);partial||=parsed.partial;if(parsed.entry)collected.push(parsed.entry);
     }catch(error){if(error===LIMIT||error===REFRESH_LIMIT||signal?.aborted)throw error;partial=true;}
   };
   try{
    const canonical=await directory(path.resolve(home),check),roots=[];
    for(const relative of provider==='codex'?['sessions','archived_sessions']:['projects']){
     const root=path.join(canonical,relative);try{await directory(root,check);available=true;roots.push(root);}catch(error){if(error===LIMIT||signal?.aborted)throw error;if(error?.code!=='ENOENT')partial=true;}
    }
    let discovery=discoveries.get(provider);
    if(discovery?.scope!==scope){await discovery?.iterator?.return();discovery={scope,iterator:null,recent:new Map()};discoveries.set(provider,discovery);}
    discovery.iterator??=discoverHistories(roots,provider==='codex'?4:1);
    // Revalidate only the small recent result set, while the background cursor
    // continues into previously unseen history instead of restarting at page 1.
    for(const [file,item] of discovery.recent){try{
     if(signature(await safeFile(item.root,file,check))===item.signature){collected.push(item.entry);next.files[item.key]=cache.files[item.key]??item.cached;partial||=item.cached.partial;seenFiles.add(file);}
     else{
      // Reserve half the provider budget for continued discovery. Changed
      // recent files use the same read accounting and are never read twice.
      // If refresh is capped, retain its pointer for next scan but emit no
      // stale metadata; unchanged refreshed entries cost no bytes next time.
      await readHistory(item.root,file,{refresh:true});const cached=next.files[item.key];
      if(cached?.entry)discovery.recent.set(file,{...item,signature:cached.signature,entry:cached.entry,cached});else discovery.recent.delete(file);
     }
    }catch(error){if(signal?.aborted||error===LIMIT)throw error;if(error===REFRESH_LIMIT){partial=true;continue;}discovery.recent.delete(file);}}
    while(true){
     check();if(entries>=MAX_ENTRIES||files>=MAX_FILES||bytes>=MAX_BYTES){partial=true;break;}
     const item=await discovery.iterator.next();if(item.done){discovery.iterator=null;break;}
     if(item.value.kind==='entry'){entries++;continue;}
     if(item.value.kind==='unsafe'){partial=true;continue;}
     const {root,file}=item.value;await readHistory(root,file);
     const key=digest(provider+'\0'+file),cached=next.files[key];if(cached?.entry)discovery.recent.set(file,{root,key,signature:cached.signature,entry:cached.entry,cached});
    }
    // Keep bounded metadata for the newest eight sessions per mapped folder.
    const sorted=[...discovery.recent].sort((a,b)=>b[1].entry.session.updatedAt.localeCompare(a[1].entry.session.updatedAt));const counts=new Map();discovery.recent=new Map(sorted.filter(([,item])=>{const folder=item.entry.folder,n=(counts.get(folder)??0)+1;counts.set(folder,n);return n<=8;}).slice(0,128));
   }catch(error){if(signal?.aborted){await discoveries.get(provider)?.iterator?.return();throw error;}if(error===LIMIT)partial=true;else{discoveries.delete(provider);if(error?.code!=='ENOENT')partial=true;}}
   for(const [key,rows] of output){const byId=new Map();for(const {folder,session} of collected){if(owners.get(folder)!==key)continue;const old=byId.get(session.id);if(!old||old.updatedAt<session.updatedAt)byId.set(session.id,{...session,lastCheckpointAt:latest(old?.lastCheckpointAt,session.lastCheckpointAt)});else old.lastCheckpointAt=latest(old.lastCheckpointAt,session.lastCheckpointAt);}
    const row=rows.find(r=>r.provider===provider);row.status=partial?'partial':available?'available':'unavailable';row.sessions=[...byId.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id)).slice(0,8);
   }
  }
  cache=next;
  if(stateRoot)try{
   deadline=monotonicNow()+5000;check();const destination=path.join(stateRoot,'project-session-index.json'),temporary=path.join(stateRoot,'.project-session-index-'+randomUUID()+'.tmp');await directory(stateRoot,check);
   await writeFile(temporary,JSON.stringify(next),{flag:'wx',mode:0o600});await rename(temporary,destination);
  }catch(error){if(signal?.aborted)throw error;for(const rows of output.values())for(const row of rows)if(row.status==='available')row.status='partial';}
  return output;
 }};
}
