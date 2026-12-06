/** Read-only observations of registered local repositories. Worktrees remain desktop-only. */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {tmpdir} from 'node:os';
const exec=promisify(execFile);
const oid=value=>typeof value==='string'&&/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(value);
const branchName=value=>typeof value==='string'&&value.length<=200&&!/[\s\x00-\x1f\x7f~^:?*\[\\]/u.test(value)&&!value.startsWith('-')&&!value.startsWith('/')&&!value.endsWith('/')&&!value.endsWith('.')&&!value.includes('..')&&!value.includes('//')&&!value.includes('@{')&&value.split('/').every(part=>part&&!part.startsWith('.')&&!part.endsWith('.lock'));
function environment(){
 const env={};for(const key of ['SystemRoot','WINDIR','COMSPEC','PATH','PATHEXT','TEMP','TMP','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','GH_CONFIG_DIR','GH_TOKEN','GITHUB_TOKEN','HTTPS_PROXY','HTTP_PROXY','NO_PROXY'])if(process.env[key])env[key]=process.env[key];
 return {...env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GCM_INTERACTIVE:'never',GH_PROMPT_DISABLED:'1'};
}
async function git(root,args,{signal}={}){
 const remote=args[0]==='ls-remote';
 return (await exec('git',['-c','core.fsmonitor=false','-c','core.hooksPath=','-c','diff.external=','-c','credential.helper=','-c','protocol.allow=never',...(remote?['-c','protocol.https.allow=always']:[]),'-C',remote?tmpdir():root,...args],{signal,timeout:remote?6000:3000,maxBuffer:256*1024,encoding:'utf8',windowsHide:true,env:environment()})).stdout;
}
function githubOrigin(raw){
 try{
  const url=new URL(raw.trim().replace(/^git@github\.com:/u,'ssh://git@github.com/'));
  if(!['https:','ssh:'].includes(url.protocol)||url.hostname.toLowerCase()!=='github.com'||url.port||url.search||url.hash||url.password||(url.username&&(url.protocol!=='ssh:'||url.username!=='git')))return null;
  const parts=url.pathname.replace(/^\//u,'').replace(/\.git$/u,'').split('/');
  return parts.length===2&&parts.every(p=>/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/u.test(p)&&p!=='.'&&p!=='..')?parts.join('/'):null;
 }catch{return null;}
}
// Existing gh credentials are used only for fixed GitHub GET endpoints. No settings change.
async function githubApi(repository,branch,{signal}={}){
 const get=async suffix=>JSON.parse((await exec('gh',['api','--method','GET',`https://api.github.com/repos/${repository}${suffix}`],{signal,timeout:4000,maxBuffer:256*1024,encoding:'utf8',windowsHide:true,env:environment()})).stdout);
 const metadata=await get(''),defaultBranch=metadata.default_branch;
 if(!branchName(defaultBranch)||metadata.full_name?.toLowerCase()!==repository.toLowerCase())throw new Error('Unusable GitHub metadata.');
 const defaultData=await get(`/branches/${encodeURIComponent(defaultBranch)}`);
 if(!oid(defaultData.commit?.sha))throw new Error('Unusable GitHub default head.');
 let branchHead=null;
 if(branch===defaultBranch)branchHead=defaultData.commit.sha;
 else if(branch){try{const data=await get(`/branches/${encodeURIComponent(branch)}`);if(!oid(data.commit?.sha))throw new Error('Unusable GitHub branch head.');branchHead=data.commit.sha;}catch(error){if(signal?.aborted)throw error;/* Only an explicit HTTP 404 proves branch absence. */if(!/HTTP 404/u.test(error.stderr??''))throw error;}}
 return {branchHead,defaultBranch,defaultHead:defaultData.commit.sha};
}
function remoteRefs(text,branch){
 let defaultBranch=null;const refs=new Map();
 for(const line of text.split(/\r?\n/u)){
  const symbolic=/^ref: refs\/heads\/(.+)\tHEAD$/u.exec(line);if(symbolic&&branchName(symbolic[1]))defaultBranch=symbolic[1];
  const ref=/^([a-f0-9]{40}(?:[a-f0-9]{24})?)\t(.+)$/u.exec(line);if(ref)refs.set(ref[2],ref[1]);
 }
 const defaultHead=defaultBranch?refs.get(`refs/heads/${defaultBranch}`)??refs.get('HEAD')??null:null;
 if(!defaultBranch||!defaultHead)throw new Error('Incomplete GitHub refs.');
 return {branchHead:branch?refs.get(`refs/heads/${branch}`)??null:null,defaultBranch,defaultHead};
}
/** Dependency seam for deterministic fixtures; callers use readProjectSyncGit. */
export function createProjectSyncGitReader({runGit=(root,args,options)=>git(root,args,options),readGithub=githubApi}={}){
 return async function read(repository,{signal}={}){
  signal?.throwIfAborted();if(!repository||typeof repository.root!=='string'||!path.isAbsolute(repository.root)||repository.root.includes('\0'))throw new Error('Registered absolute repository root required.');
  const root=repository.root,options={signal},run=(args)=>runGit(root,args,options,git);
  const attempt=async args=>{try{return await run(args);}catch{signal?.throwIfAborted();return null;}};
  const rawBranch=(await attempt(['symbolic-ref','--quiet','--short','HEAD']))?.trim();
  const rawHead=(await attempt(['rev-parse','--verify','HEAD']))?.trim();
  const dirty=await attempt(['status','--porcelain=v1','-z','--untracked-files=normal','--ignore-submodules=none']);
  const local={branch:branchName(rawBranch)?rawBranch:null,head:oid(rawHead)?rawHead:null,dirty:dirty===null?null:dirty.length>0};
  const worktreeText=await attempt(['worktree','list','--porcelain','-z']);
  const worktrees=[...new Set((worktreeText??'').split('\0').filter(s=>s.startsWith('worktree ')).map(s=>s.slice(9)).filter(p=>path.isAbsolute(p)&&!p.includes('\n')).map(p=>path.resolve(p).replaceAll('\\','/')))];
  const github={status:'unavailable',repository:null,branchHead:null,defaultBranch:null,defaultHead:null,relationship:'unknown',integration:'unknown'};
  const result={local,github,worktrees};
  let origin;
  try{origin=await run(['config','--local','--get','remote.origin.url']);}
  catch(error){signal?.throwIfAborted();if(error.code===1)github.status='no-remote';return result;}
  if(!origin.trim()){github.status='no-remote';return result;}
  const repositorySlug=githubOrigin(origin);
  if(!repositorySlug){github.status='not-github';return result;}
  github.repository='github.com/'+repositorySlug;
  try{
   let observed;
   try{observed=remoteRefs(await run(['ls-remote','--symref',`https://github.com/${repositorySlug}.git`,'HEAD',...(local.branch?[`refs/heads/${local.branch}`]:[])]),local.branch);}
   catch{signal?.throwIfAborted();observed=await readGithub(repositorySlug,local.branch,options);}
   Object.assign(github,observed,{status:'current'});
  }catch{signal?.throwIfAborted();return result;}
  const complete=(await attempt(['rev-parse','--is-shallow-repository']))?.trim()==='false';
  const exists=async head=>oid(head)&&(await attempt(['cat-file','-e',`${head}^{commit}`]))!==null;
  const ancestor=async(a,b)=>{
   try{await run(['merge-base','--is-ancestor',a,b]);return true;}catch(error){signal?.throwIfAborted();return error.code===1?false:null;}
  };
  if(!local.head)github.relationship='unknown';
  else if(!local.branch)github.relationship='detached';
  else if(!github.branchHead)github.relationship='unpublished';
  else if(local.head===github.branchHead)github.relationship='same';
  else{
   github.relationship='different';
   if(await exists(local.head)&&await exists(github.branchHead)){
    const ahead=await ancestor(github.branchHead,local.head),behind=await ancestor(local.head,github.branchHead);
    github.relationship=ahead===true?'ahead':behind===true?'behind':'different';
    if(ahead===false&&behind===false&&complete){
     try{const base=(await run(['merge-base',local.head,github.branchHead])).trim();if(oid(base))github.relationship='diverged';}
     catch{signal?.throwIfAborted();}
    }
   }
  }
  if(local.head&&local.head===github.defaultHead)github.integration='at-default';
  else if(await exists(local.head)&&await exists(github.defaultHead)){
   const included=await ancestor(local.head,github.defaultHead);github.integration=included===true?'included':included===false&&complete?'not-included':'unknown';
  }
  return result;
 };
}
export const readProjectSyncGit=createProjectSyncGitReader();
