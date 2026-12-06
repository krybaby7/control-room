/** Bounded, read-only evidence pack for one project briefing: recent commits on local and
 * GitHub branches (after one `git fetch` with the PC's existing Git credentials), uncommitted
 * work, pull requests when the GitHub CLI is signed in, and the last few local Codex and
 * Claude Code chats for this repository. Everything is counted and clipped; nothing is
 * executed from the repository and no transcript leaves the PC except the clipped excerpts
 * that ride in the one model prompt. */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {repositoryIdentity,digest,forbiddenPath,snapshotRepository} from './snapshot.mjs';
import {readCodexChatContext} from './codex-chat-context.mjs';
import {chatTextHasSecret,redactChatText} from './chat-context.mjs';
import {readCloudOwnerTurns,readImportedCloudOwnerTurns,mergeCloudOwnerSessions,CLOUD_OWNER_LIMITS} from './cloud-owner-turns.mjs';
const exec=promisify(execFile);
export const EVIDENCE_LIMITS=Object.freeze({days:14,branches:24,commitsPerBranch:10,commits:160,pullRequests:25,sessionsPerProvider:5,messagesPerSession:10,charactersPerMessage:1200,charactersPerSession:2800,chatCharacters:16000,ownerSessions:24,readMessages:60,ownerTurnsPerSession:60,charactersPerTurn:700,ownerCharacters:60000,coverageNotesCharacters:6000,coverageOnlySessions:4,uncommittedPaths:40,bundleBytes:160000,fetchMs:60000,ghMs:20000});
const secretText=/(?:-----BEGIN .*PRIVATE KEY-----|\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|client[_-]?secret)\s*[=:]\s*["']?[^\s"']{8,}|\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{12,}|\bAKIA[0-9A-Z]{16}\b)/i;
const clean=(text,max)=>{const value=String(text??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu,'').trim();if(secretText.test(value))return '[filtered]';return value.length>max?value.slice(0,max-1)+'…':value;};
function gitEnvironment(network){const env={};for(const key of ['SystemRoot','WINDIR','COMSPEC','PATH','PATHEXT','TEMP','TMP','USERPROFILE','HOME','LOCALAPPDATA','APPDATA','SSH_AUTH_SOCK'])if(process.env[key])env[key]=process.env[key];
 // Network reads keep the user's own credential helper configuration but never prompt.
 Object.assign(env,network?{GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',GIT_OPTIONAL_LOCKS:'0'}:{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_OPTIONAL_LOCKS:'0'});return env;}
async function git(root,args,{signal,timeout=15000,network=false}={}){return (await exec('git',['-c','core.fsmonitor=false','-c','core.hooksPath=','-c','diff.external=','-c','protocol.ext.allow=never','-C',root,...args],{signal,timeout,env:gitEnvironment(network),encoding:'utf8',maxBuffer:4*1024*1024,windowsHide:true})).stdout;}
/** Host and path of a remote URL without credentials; other configured remotes (local paths) are named without exposing them. */
export function remoteIdentity(raw){if(typeof raw!=='string'||raw.length>4096||!raw.trim())return null;try{const u=new URL(raw.trim().replace(/^git@([^:]+):/,'ssh://git@$1/'));if(!['https:','ssh:','git:'].includes(u.protocol)||u.search||u.hash)return 'local-remote';return (u.host.toLowerCase()+'/'+u.pathname.replace(/^\/+|\/+$/g,'').replace(/\.git$/i,'')).slice(0,200);}catch{return 'local-remote';}}
const lines=text=>text.split('\n').map(line=>line.replace(/\r$/,'')).filter(Boolean);
async function readRefs(root,prefix,signal){const out=await git(root,['for-each-ref','--sort=-committerdate','--format=%(refname:short)%1f%(objectname)%1f%(committerdate:iso-strict)',prefix],{signal}).catch(()=>'');return lines(out).map(line=>{const [name,sha,at]=line.split('\u001f');return {name,sha,at:Number.isFinite(Date.parse(at))?new Date(at).toISOString():null};}).filter(ref=>ref.name&&/^[a-f0-9]{40,64}$/.test(ref.sha)&&!/\/HEAD$/.test(ref.name)&&ref.name!=='HEAD');}
async function readCommits(root,ref,since,signal,max){const out=await git(root,['log',ref,'-n',String(max),'--since='+since,'--no-decorate','--format=%H%x1f%cI%x1f%an%x1f%s'],{signal}).catch(()=>'');return lines(out).map(line=>{const [sha,at,author,subject]=line.split('\u001f');return {sha:sha.slice(0,10),at:Number.isFinite(Date.parse(at))?new Date(at).toISOString():null,author:clean(author,60),subject:clean(subject,140)};}).filter(row=>row.sha);}
async function defaultBranch(root,remote,locals,signal){
 if(remote){const head=(await git(root,['symbolic-ref','-q','--short','refs/remotes/origin/HEAD'],{signal}).catch(()=>'')).trim();if(head)return head;for(const name of ['origin/main','origin/master'])if(await git(root,['rev-parse','--verify','-q',name+'^{commit}'],{signal}).then(()=>true,()=>false))return name;}
 for(const name of ['main','master'])if(locals.some(ref=>ref.name===name))return name;return locals[0]?.name??null;
}
async function compare(root,base,ref,signal){if(!base||base===ref)return {ahead:null,behind:null,merged:null};const counts=(await git(root,['rev-list','--left-right','--count',`${base}...${ref}`],{signal}).catch(()=>'')).trim().split(/\s+/);const behind=Number(counts[0]),ahead=Number(counts[1]);const merged=await git(root,['merge-base','--is-ancestor',ref,base],{signal}).then(()=>true,error=>error?.code===1?false:null);return {ahead:Number.isSafeInteger(ahead)?ahead:null,behind:Number.isSafeInteger(behind)?behind:null,merged};}
async function readUncommitted(root,signal,snapshot=snapshotRepository){const status=(await git(root,['status','--porcelain=v1','-z','--untracked-files=normal','--ignore-submodules=all'],{signal}).catch(()=>'')).split('\0').filter(Boolean);const paths=[];for(const entry of status){const path=entry.slice(3).replaceAll('\\','/');if(!path)continue;paths.push(forbiddenPath(path)?'[excluded path]':clean(path,160));}const shortstat=clean((await git(root,['diff','--shortstat','--ignore-submodules=all','HEAD'],{signal}).catch(()=>'')).trim(),200);const result={files:status.length,paths:paths.slice(0,EVIDENCE_LIMITS.uncommittedPaths),summary:shortstat||null};
 // Reuse the bounded source reader's path, link, secret and cancellation rules.
 // Only its digest participates locally; source excerpts never enter this bundle.
 // A working tree beyond the source reader's bounds keeps a coarser digest of its status and change
 // counts, so a large folder never stops the briefing itself.
 if(status.length){const read=await snapshot(root,{signal}).catch(error=>{if(signal?.aborted)throw error;return null;});Object.defineProperty(result,'contentFingerprint',{value:read?read.sha256:digest(JSON.stringify({status,shortstat}))});}
 return result;}
async function readPullRequests(remote,signal,{ghMs=EVIDENCE_LIMITS.ghMs}={}){
 const match=/^github\.com\/([^/]+\/[^/]+)$/.exec(remote??'');if(!match)return null;
 const env={...gitEnvironment(true),GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',NO_COLOR:'1'};
 try{const out=(await exec(process.platform==='win32'?'gh.exe':'gh',['pr','list','--repo',match[1],'--state','all','--limit',String(EVIDENCE_LIMITS.pullRequests),'--json','number,title,state,isDraft,headRefName,baseRefName,updatedAt,mergedAt,reviewDecision,author'],{signal,timeout:ghMs,env,encoding:'utf8',maxBuffer:1024*1024,windowsHide:true})).stdout;
  const rows=JSON.parse(out);if(!Array.isArray(rows))return null;
  return rows.slice(0,EVIDENCE_LIMITS.pullRequests).map(row=>({number:Number.isSafeInteger(row.number)?row.number:null,title:clean(row.title,140),state:clean(row.state,20).toLowerCase(),draft:row.isDraft===true,head:clean(row.headRefName,120),base:clean(row.baseRefName,120),updatedAt:Number.isFinite(Date.parse(row.updatedAt))?new Date(row.updatedAt).toISOString():null,mergedAt:row.mergedAt&&Number.isFinite(Date.parse(row.mergedAt))?new Date(row.mergedAt).toISOString():null,review:clean(row.reviewDecision??'',40)||null,author:clean(row.author?.login??'',60)||null})).filter(row=>row.number!==null);
 }catch{return null;}
}
const omission='[… omitted …]';
const cloudProviders=Object.freeze(['claude-cloud','codex-cloud']);
function shorten(text,limit){if(text.length<=limit)return text;const available=limit-omission.length,head=Math.ceil(available/2);return text.slice(0,head)+omission+text.slice(-(available-head));}
/** Whole messages that look like credentials are dropped; local paths are redacted. */
export function sanitizeSessions(raw,provider){
 const sessions=Array.isArray(raw?.sessions)?raw.sessions:raw?.status==='included'&&Array.isArray(raw.messages)?[{latestAt:raw.latestAt,messages:raw.messages,truncated:raw.truncated}]:[];
 const kept=[];let messages=0,characters=0;
 for(const session of sessions.slice(0,EVIDENCE_LIMITS.sessionsPerProvider)){
  const latestAt=typeof session.latestAt==='string'&&Number.isFinite(Date.parse(session.latestAt))?new Date(session.latestAt).toISOString():null;
  const selected=[];let budget=EVIDENCE_LIMITS.charactersPerSession,truncated=!!session.truncated;
  for(const row of (Array.isArray(session.messages)?session.messages:[]).slice(-EVIDENCE_LIMITS.messagesPerSession)){
   if(!['user','assistant'].includes(row?.role)||typeof row.text!=='string'||Buffer.byteLength(row.text)>65536||chatTextHasSecret(row.text)){truncated=true;continue;}
   const text=shorten(redactChatText(row.text),Math.min(EVIDENCE_LIMITS.charactersPerMessage,budget));if(!text){truncated=true;continue;}
   if(text!==row.text)truncated=true;selected.push({role:row.role,text});budget-=text.length;if(budget<=0){truncated=true;break;}
  }
  if(!selected.length)continue;
  kept.push({latestAt,messages:selected,truncated});messages+=selected.length;characters+=selected.reduce((sum,row)=>sum+row.text.length,0);
 }
 const status=kept.length?'included':raw?.status==='not-found'?'not-found':'unavailable';
 return {summary:{provider,status,sessions:kept.length,messages,latestAt:kept[0]?.latestAt??null},sessions:kept,characters};
}
function cloudSessionMetadata(session){
 const metadata={source:'cloud',origin:'repository-handoff'};
 for(const [key,output,limit] of [['sessionId','sessionId',128],['title','title',200],['assistant','assistant',80],['source','handoffSource',500]])if(typeof session[key]==='string'&&!chatTextHasSecret(session[key])){const value=clean(redactChatText(session[key]),limit);if(value)metadata[output]=value;}
 if(typeof session.createdAt==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/u.test(session.createdAt)&&Number.isFinite(Date.parse(session.createdAt)))metadata.createdAt=session.createdAt;
 if(typeof session.coverageNotes==='string')metadata.coverageNotes=Buffer.byteLength(session.coverageNotes)>65536||chatTextHasSecret(session.coverageNotes)?'[coverage notes filtered]':shorten(redactChatText(session.coverageNotes),EVIDENCE_LIMITS.coverageNotesCharacters)||'[coverage notes unavailable]';
 return metadata;
}
/** The owner's own turns, kept apart from the clipped conversation excerpts: these are where the owner's
 * intentions are stated. Whole turns that look like credentials are dropped; local paths are redacted. */
/** A turn the owner pasted from another assistant rather than wrote: a handoff brief carried into a new
 * session. Its intentions were already stated, in the owner's own words, in the conversation that produced
 * it, so it is left out of the owner's turns. The owner's own style (short lines, at most bullet points)
 * never matches: the test needs the paste marker, an assistant-written opener, or a long text organised
 * under several headings. */
export function isPastedBrief(text){
 if(typeof text!=='string')return false;
 if(/<pasted_content\b/u.test(text))return true;
 const head=text.trimStart().slice(0,160);
 if(/^(You are |You're |You’re |Background \(from the session|# [A-Z])/u.test(head)&&text.length>=600)return true;
 const headings=(text.match(/^#{1,4} \S/gmu)??[]).length;
 return text.length>=800&&headings>=3;
}
export function ownerTurnsFrom(raw,provider){
 const sessions=Array.isArray(raw?.sessions)?raw.sessions:[];
 const kept=[];
 for(const session of sessions.slice(0,EVIDENCE_LIMITS.ownerSessions)){
  const latestAt=typeof session.latestAt==='string'&&Number.isFinite(Date.parse(session.latestAt))?new Date(session.latestAt).toISOString():null;
  const turns=[],turnTimestamps=[];let truncated=!!session.truncated,pastedBriefs=0;
  for(const row of (Array.isArray(session.messages)?session.messages:[])){
   if(row?.role!=='user'||typeof row.text!=='string')continue;
   if(Buffer.byteLength(row.text)>65536||chatTextHasSecret(row.text)){truncated=true;continue;}
   if(isPastedBrief(row.text)){pastedBriefs++;continue;}
   const text=shorten(redactChatText(row.text).trim(),EVIDENCE_LIMITS.charactersPerTurn);if(!text){truncated=true;continue;}
   if(text!==row.text)truncated=true;turns.push(text);turnTimestamps.push(typeof row.timestamp==='string'&&Number.isFinite(Date.parse(row.timestamp))?new Date(row.timestamp).toISOString():null);
  }
  if(!turns.length)continue;
  if(turns.length>EVIDENCE_LIMITS.ownerTurnsPerSession){truncated=true;const excess=turns.length-EVIDENCE_LIMITS.ownerTurnsPerSession;turns.splice(0,excess);turnTimestamps.splice(0,excess);}
  const metadata={};
  if(!cloudProviders.includes(provider)&&typeof session.sessionId==='string'&&/^[a-zA-Z0-9_-]{1,48}$/u.test(session.sessionId))metadata.sessionId=session.sessionId;
  if(cloudProviders.includes(provider)){
   Object.assign(metadata,cloudSessionMetadata(session),{turnTimestamps});
   if(typeof session.coverageNotes==='string')truncated=true;
  }
  kept.push({provider,latestAt,turns,truncated,...(pastedBriefs?{pastedBriefs}:{}),...metadata});
 }
 return kept;
}
/** Newest sessions first, but every session newer than the previous briefing comes before any older one,
 * so the ledger always sees what changed since. Older sessions fill the remaining budget. */
export function selectOwnerSessions(sessions,{previousUntil=null,budget=EVIDENCE_LIMITS.ownerCharacters}={}){
 const since=previousUntil?Date.parse(previousUntil):null;
 const at=row=>row.latestAt?Date.parse(row.latestAt):0;
 const fresh=since===null?[...sessions]:sessions.filter(row=>at(row)>since),old=since===null?[]:sessions.filter(row=>at(row)<=since);
 const ordered=[...fresh.sort((a,b)=>at(b)-at(a)),...old.sort((a,b)=>at(b)-at(a))];
 const picked=[];let used=0;
 for(const session of ordered){
  if(picked.length>=EVIDENCE_LIMITS.ownerSessions)break;
  const turns=[...session.turns],turnTimestamps=session.turnTimestamps?[...session.turnTimestamps]:null;let truncated=session.truncated;
  while(turns.length&&used+turns.reduce((sum,text)=>sum+text.length,0)>budget){turns.shift();turnTimestamps?.shift();truncated=true;}
  if(!turns.length)break;
  used+=turns.reduce((sum,text)=>sum+text.length,0);
  picked.push({...session,turns,...(turnTimestamps?{turnTimestamps}:{}),truncated,sinceLastBriefing:since!==null&&at(session)>since});
 }
 const stamps=picked.map(row=>row.latestAt).filter(Boolean).sort();
 const summary={sessions:picked.length,turns:picked.reduce((sum,row)=>sum+row.turns.length,0),characters:used,earliestAt:stamps[0]??null,latestAt:stamps.at(-1)??null};
 return {sessions:picked,summary};
}
/** Merge only the already-selected repository version with private imports. This local digest
 * includes the bounded raw import fingerprint; it never enters stored coverage or transport. */
export function combineCloudOwnerEvidence(repository,imported){
 const sessions=mergeCloudOwnerSessions(repository.sessions,imported.sessions);
 const distinct=new Set([...repository.sessions,...imported.sessions].map(session=>session.provider+'\0'+session.sessionId.replace(/^(?:session_|cse_)(?=.)/u,''))).size;
 const truncated=repository.truncated===true||imported.truncated===true||distinct>sessions.length;
 const status=sessions.some(session=>session.messages.length)?'included':repository.status==='not-found'&&imported.status==='not-found'?'not-found':'unavailable';
 const sources=[repository,imported],availableProviders=cloudProviders.filter(provider=>sources.some(source=>source.availableProviders?.includes(provider)||source.sessions.some(session=>session.provider===provider)));
 const providerFailures=Object.fromEntries(cloudProviders.map(provider=>[provider,sources.reduce((count,source)=>{const failures=source.providerFailures?.[provider];return count+(Number.isSafeInteger(failures)&&failures>0?failures:0);},0)]));
 return {status,sessions,truncated,availableProviders,providerFailures,fingerprint:digest(JSON.stringify({status,sessions,truncated,availableProviders,providerFailures,imports:imported.fingerprint??null}))};
}
/** Coverage describes retained turns after every evidence-selection and byte limit. */
export function cloudTurnCoverage(cloud,ownerSessions){
 return cloudProviders.map(provider=>{const retained=ownerSessions.filter(row=>row.provider===provider&&row.turns?.length),available=cloud.availableProviders?.includes(provider)||cloud.sessions.some(row=>row.provider===provider),failed=cloud.providerFailures?.[provider]>0;return {provider,status:retained.length?'included':available||failed?'unavailable':'not-found',sessions:retained.length,turns:retained.reduce((sum,row)=>sum+row.turns.length,0)};});
}
async function readChats(root,{signal,codexHome,claudeHome,importedChatsRoot,remote,previousUntil=null,refs=[]}){
 const worktreeList=await git(root,['worktree','list','--porcelain','-z'],{signal,timeout:5000}).catch(()=>{signal?.throwIfAborted();return '';});
 const worktreeRoots=worktreeList.split('\0').filter(field=>field.startsWith('worktree ')).map(field=>field.slice(9)).filter(folder=>folder!==root).slice(0,16);
 const codex=await readCodexChatContext({repositoryRoot:root,worktreeRoots,signal,configRoot:codexHome,maxSessions:EVIDENCE_LIMITS.ownerSessions,maxMessages:EVIDENCE_LIMITS.readMessages}).catch(()=>{signal?.throwIfAborted();return {provider:'codex',status:'unavailable',messages:[]};});
 const claude=await import('./claude-chat-context.mjs').then(m=>m.readClaudeChatContext({repositoryRoot:root,worktreeRoots,signal,configRoot:claudeHome,maxSessions:EVIDENCE_LIMITS.ownerSessions,maxMessages:EVIDENCE_LIMITS.readMessages})).catch(()=>{signal?.throwIfAborted();return {provider:'claude',status:'unavailable',messages:[]};});
 const repository=await readCloudOwnerTurns({repositoryRoot:root,signal,refs:refs.slice(0,CLOUD_OWNER_LIMITS.refs)}).catch(()=>{signal?.throwIfAborted();return {status:'unavailable',sessions:[],truncated:true};});
 const match=/^github\.com\/([^/]+)\/([^/]+)$/u.exec(remote??'');
 const imported=await readImportedCloudOwnerTurns({repositoryRoot:root,importedRoot:importedChatsRoot,signal,origin:match?{owner:match[1],repo:match[2]}:null}).catch(()=>{signal?.throwIfAborted();return {status:'unavailable',sessions:[],truncated:true};});
 const cloud=combineCloudOwnerEvidence(repository,imported);
 const clean=[sanitizeSessions(codex,'codex'),sanitizeSessions(claude,'claude')];
 let characters=clean.reduce((sum,row)=>sum+row.characters,0);
 // Trim the oldest sessions first until the chat budget holds.
 while(characters>EVIDENCE_LIMITS.chatCharacters){const longest=clean.filter(row=>row.sessions.length).sort((a,b)=>b.sessions.length-a.sessions.length)[0];if(!longest)break;const dropped=longest.sessions.pop();longest.summary.sessions=longest.sessions.length;longest.summary.messages-=dropped.messages.length;longest.characters-=dropped.messages.reduce((sum,row)=>sum+row.text.length,0);if(!longest.sessions.length)longest.summary.status='unavailable';characters=clean.reduce((sum,row)=>sum+row.characters,0);}
 const cloudSessions=cloudProviders.flatMap(provider=>ownerTurnsFrom({...cloud,sessions:cloud.sessions.filter(row=>row.provider===provider)},provider));
 const cloudCoverageNotes=[];let coverageCharacters=0;
 for(const session of cloud.sessions){
  if(!cloudProviders.includes(session.provider)||session.messages.length||typeof session.coverageNotes!=='string')continue;
  const remaining=EVIDENCE_LIMITS.coverageNotesCharacters-coverageCharacters;if(cloudCoverageNotes.length>=EVIDENCE_LIMITS.coverageOnlySessions||remaining<omission.length+2)break;
  const metadata=cloudSessionMetadata(session);metadata.coverageNotes=shorten(metadata.coverageNotes,remaining);coverageCharacters+=metadata.coverageNotes.length;
  cloudCoverageNotes.push({provider:session.provider,...metadata,hasOwnerTurns:false,truncated:true});
 }
 const owner=selectOwnerSessions([...ownerTurnsFrom(codex,'codex'),...ownerTurnsFrom(claude,'claude'),...cloudSessions.slice(0,CLOUD_OWNER_LIMITS.sessions)],{previousUntil});
 // Raw private import changes and sanitized repository evidence participate only in this
 // local change detector, independently of the previous ledger and final pack trimming.
 const cloudOwnerSha256=cloud.fingerprint;
 return {chats:clean,owner,cloud,cloudOwnerSha256,cloudCoverageNotes};
}
/** Collect the evidence pack. `fetchRemote=false` skips the network read (stale remote refs are still used). */
export async function collectBriefingEvidence(root,{signal,now=()=>new Date().toISOString(),days=EVIDENCE_LIMITS.days,fetchRemote=true,codexHome,claudeHome,importedChatsRoot,pullRequests=readPullRequests,previous=null,snapshot=snapshotRepository}={}){
 signal?.throwIfAborted();
 const identity=await repositoryIdentity(root,{signal}),until=now(),since=new Date(Date.parse(until)-days*86400000).toISOString();
 const branch=(await git(identity.root,['symbolic-ref','-q','--short','HEAD'],{signal}).catch(()=>'')).trim()||null;
 const remoteUrl=(await git(identity.root,['config','--local','--get','remote.origin.url'],{signal}).catch(()=>'')).trim(),remote=remoteIdentity(remoteUrl);
 let cloudStatus='no-remote',fetchedAt=null,fetchError=null;
 if(remote){cloudStatus='stale';if(fetchRemote){try{await git(identity.root,['fetch','--prune','--no-recurse-submodules','--quiet','origin'],{signal,timeout:EVIDENCE_LIMITS.fetchMs,network:true});cloudStatus='fetched';fetchedAt=now();}catch(error){if(signal?.aborted)throw error;fetchError='GitHub could not be reached from this PC; branches below are as last fetched.';}}}
 const locals=(await readRefs(identity.root,'refs/heads',signal)).slice(0,EVIDENCE_LIMITS.branches);
 const remotes=remote?(await readRefs(identity.root,'refs/remotes/origin',signal)).slice(0,EVIDENCE_LIMITS.branches):[];
 if(remote&&!remotes.length&&cloudStatus==='stale')cloudStatus='unavailable';
 const base=await defaultBranch(identity.root,remote,locals,signal);
 const seen=new Set();let total=0;
 async function describe(refs,scope){const result=[];for(const ref of refs){signal?.throwIfAborted();if(total>=EVIDENCE_LIMITS.commits)break;const commits=(await readCommits(identity.root,ref.name,since,signal,EVIDENCE_LIMITS.commitsPerBranch)).filter(row=>!seen.has(row.sha));for(const row of commits)seen.add(row.sha);total+=commits.length;const relation=await compare(identity.root,base,ref.name,signal);result.push({name:clean(ref.name,120),scope,lastCommitAt:ref.at,isDefault:ref.name===base,...relation,commits});}return result;}
 const localBranches=await describe(locals,'local'),cloudBranches=await describe(remotes,'cloud');
 const uncommitted=await readUncommitted(identity.root,signal,snapshot);
 const prs=remote&&/^github\.com\//.test(remote)?await pullRequests(remote,signal):null;
 const {chats,owner,cloud,cloudOwnerSha256,cloudCoverageNotes}=await readChats(identity.root,{signal,codexHome,claudeHome,importedChatsRoot,remote,previousUntil:previous?.until??null,refs:remotes.map(ref=>ref.sha)});
 const latest=rows=>rows.map(row=>row.lastCommitAt).filter(Boolean).sort().at(-1)??null;
 const bundle={repository:{name:identity.name,branch,head:identity.head,dirty:identity.dirty,defaultBranch:base,remote,cloudStatus,fetchError},window:{since,until},localBranches,cloudBranches,uncommitted,pullRequests:prs,chats:chats.map(row=>({provider:row.summary.provider,status:row.summary.status,sessions:row.sessions})),ownerTurns:owner.sessions,cloudCoverageNotes,previous};
 while(Buffer.byteLength(JSON.stringify(bundle))>EVIDENCE_LIMITS.bundleBytes){const longest=[...bundle.localBranches,...bundle.cloudBranches].sort((a,b)=>b.commits.length-a.commits.length)[0];if(longest?.commits.length)longest.commits.pop();else{const chat=bundle.chats.filter(row=>row.sessions.length).sort((a,b)=>Date.parse(a.sessions.at(-1).latestAt??0)-Date.parse(b.sessions.at(-1).latestAt??0))[0];if(chat)chat.sessions.pop();else if(bundle.ownerTurns.length)bundle.ownerTurns.pop();else throw new Error('Briefing evidence exceeds the finite bundle bound.');}}
 // Coverage describes the final retained pack, including any byte-budget omissions.
 const ownerSummary=selectOwnerSessions(bundle.ownerTurns,{previousUntil:previous?.until??null}).summary;
 const chatSummaries=bundle.chats.map(row=>({provider:row.provider,status:row.sessions.length?'included':row.status==='not-found'?'not-found':'unavailable',sessions:row.sessions.length,messages:row.sessions.reduce((sum,session)=>sum+session.messages.length,0),latestAt:row.sessions[0]?.latestAt??null}));
 const cloudTurns=cloudTurnCoverage(cloud,bundle.ownerTurns);
 const summary={window:{since,until},local:{branch,commits:localBranches.reduce((sum,row)=>sum+row.commits.length,0),branches:localBranches.length,latestCommitAt:latest(localBranches),uncommittedFiles:uncommitted.files},cloud:{status:cloudStatus,remote,branches:cloudBranches.length,commits:cloudBranches.reduce((sum,row)=>sum+row.commits.length,0),latestCommitAt:latest(cloudBranches),pullRequests:prs?prs.length:null,openPullRequests:prs?prs.filter(row=>row.state==='open').length:null,fetchedAt},chats:chatSummaries,cloudTurns,framing:null,ownerTurns:ownerSummary,previous:previous?{runId:previous.runId,until:previous.until,intentions:previous.intentions.length}:null,inputSha256:digest(JSON.stringify(bundle))};
 summary.repositories=[{key:identity.key,name:identity.name,...Object.fromEntries(['local','cloud','chats','ownerTurns','cloudTurns'].map(key=>[key,summary[key]]))}];
 return {identity,branch,bundle,summary,fingerprint:workFingerprint({head:identity.head,uncommitted,locals,remotes,chats:chats.map(row=>row.summary.latestAt),cloudOwnerSha256})};
}
function workFingerprint({head,uncommitted,locals,remotes,chats,cloudOwnerSha256}){return digest(JSON.stringify({head,uncommitted:uncommitted.paths,contentFingerprint:uncommitted.contentFingerprint??null,locals:locals.map(ref=>[ref.name,ref.sha]),remotes:remotes.map(ref=>[ref.name,ref.sha]),chats,cloudOwnerSha256}));}
/** Bounded change detector: heads, safe source content, remote refs and chat recency. */
export async function computeWorkFingerprint(root,{signal,fetchRemote=true,codexHome,claudeHome,importedChatsRoot}={}){
 if(Array.isArray(root))return computeProjectWorkFingerprint(root,{signal,fetchRemote,codexHome,claudeHome,importedChatsRoot});
 signal?.throwIfAborted();const identity=await repositoryIdentity(root,{signal});
 const remoteUrl=(await git(identity.root,['config','--local','--get','remote.origin.url'],{signal}).catch(()=>'')).trim(),remote=remoteIdentity(remoteUrl);
 if(remote&&fetchRemote)await git(identity.root,['fetch','--prune','--no-recurse-submodules','--quiet','origin'],{signal,timeout:EVIDENCE_LIMITS.fetchMs,network:true}).catch(error=>{if(signal?.aborted)throw error;});
 const locals=(await readRefs(identity.root,'refs/heads',signal)).slice(0,EVIDENCE_LIMITS.branches),remotes=remote?(await readRefs(identity.root,'refs/remotes/origin',signal)).slice(0,EVIDENCE_LIMITS.branches):[];
 const uncommitted=await readUncommitted(identity.root,signal),{chats,cloudOwnerSha256}=await readChats(identity.root,{signal,codexHome,claudeHome,importedChatsRoot,remote,refs:remotes.map(ref=>ref.sha)});
 return workFingerprint({head:identity.head,uncommitted,locals,remotes,chats:chats.map(row=>row.summary.latestAt),cloudOwnerSha256});
}

/** Project readers preserve the bounded, repository-scoped readers and merge only safe evidence. */
function projectRepositories(repositories){
 if(!Array.isArray(repositories)||!repositories.length||repositories.length>4||repositories.some(row=>!row||typeof row.key!=='string'||typeof row.root!=='string')||new Set(repositories.map(row=>row.key)).size!==repositories.length)throw new Error('Invalid project repositories.');
 return repositories;
}
export function combineProjectWorkFingerprints(parts){return digest(JSON.stringify([...parts].sort((a,b)=>a[0].localeCompare(b[0]))));}
export async function computeProjectWorkFingerprint(repositories,options={}){
 const parts=await Promise.all(projectRepositories(repositories).map(async row=>{const identity=await repositoryIdentity(row.root,{signal:options.signal});if(identity.key!==row.key)throw new Error('Project repository identity differs.');return [row.key,await computeWorkFingerprint(row.root,options)];}));
 return combineProjectWorkFingerprints(parts);
}
export async function collectProjectBriefingEvidence(repositories,options={}){
 const packs=await Promise.all(projectRepositories(repositories).map(async row=>{const pack=await collectBriefingEvidence(row.root,options);if(pack.identity.key!==row.key)throw new Error('Project repository identity differs.');return pack;}));
 const first=packs[0],previous=options.previous??null;
 const owner=selectOwnerSessions(packs.flatMap(pack=>pack.bundle.ownerTurns.map(row=>({...row,repositoryKey:pack.identity.key}))),{previousUntil:previous?.until??null});
 const sections=packs.map(pack=>({repositoryKey:pack.identity.key,name:pack.identity.name,...pack.bundle,previous:undefined,ownerTurns:undefined}));
 const bundle={window:first.bundle.window,repositories:sections,ownerTurns:owner.sessions,previous};
 // All folders share the original byte bound. Commits and chat excerpts are expendable before owner turns.
 while(Buffer.byteLength(JSON.stringify(bundle))>EVIDENCE_LIMITS.bundleBytes){
  const branches=sections.flatMap(row=>[...row.localBranches,...row.cloudBranches]),branch=branches.filter(row=>row.commits.length).sort((a,b)=>Date.parse(a.commits.at(-1)?.at??0)-Date.parse(b.commits.at(-1)?.at??0))[0];
  if(branch){branch.commits.pop();continue;}
  const chats=sections.flatMap(row=>row.chats).filter(row=>row.sessions.length),chat=chats.sort((a,b)=>Date.parse(a.sessions.at(-1)?.latestAt??0)-Date.parse(b.sessions.at(-1)?.latestAt??0))[0];
  if(chat){chat.sessions.pop();continue;}
  if(bundle.ownerTurns.length){bundle.ownerTurns.pop();continue;}
  const notes=sections.filter(row=>row.cloudCoverageNotes?.length).sort((a,b)=>Date.parse(a.cloudCoverageNotes.at(-1)?.latestAt??0)-Date.parse(b.cloudCoverageNotes.at(-1)?.latestAt??0))[0];
  if(notes){notes.cloudCoverageNotes.pop();continue;}
  throw new Error('Briefing evidence exceeds the finite bundle bound.');
 }
 const repositoriesSummary=packs.map((pack,index)=>{const section=sections[index],turns=bundle.ownerTurns.filter(row=>row.repositoryKey===pack.identity.key);return {key:pack.identity.key,name:pack.identity.name,local:{...pack.summary.local,commits:section.localBranches.reduce((sum,row)=>sum+row.commits.length,0)},cloud:{...pack.summary.cloud,commits:section.cloudBranches.reduce((sum,row)=>sum+row.commits.length,0)},chats:section.chats.map(row=>({provider:row.provider,status:row.sessions.length?'included':row.status==='not-found'?'not-found':'unavailable',sessions:row.sessions.length,messages:row.sessions.reduce((sum,session)=>sum+session.messages.length,0),latestAt:row.sessions[0]?.latestAt??null})),ownerTurns:selectOwnerSessions(turns).summary,cloudTurns:pack.summary.cloudTurns.map(row=>{const retained=turns.filter(session=>session.provider===row.provider);return {...row,status:retained.length?'included':row.status==='not-found'?'not-found':'unavailable',sessions:retained.length,turns:retained.reduce((sum,session)=>sum+session.turns.length,0)};})};});
 const summary={...first.summary,...repositoriesSummary[0],repositories:repositoriesSummary,ownerTurns:selectOwnerSessions(bundle.ownerTurns).summary,inputSha256:digest(JSON.stringify(bundle))};delete summary.key;delete summary.name;
 return {...first,identities:packs.map(pack=>({...pack.identity,branch:pack.branch})),bundle,summary,fingerprint:combineProjectWorkFingerprints(packs.map(pack=>[pack.identity.key,pack.fingerprint]))};
}
