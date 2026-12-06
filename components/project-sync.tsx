'use client';

import {useState} from 'react';
import type {ProjectSyncFolder,SavedProjectSync} from '../shared/project-sync.mjs';
import {PROJECT_SYNC_FRESHNESS_MS,PROJECT_SYNC_PROTOCOL} from '../shared/project-sync.mjs';
import type {ProjectTile} from '@/lib/dashboard/model';
import {relativeTime} from '@/lib/dashboard/format';
import type {BriefingFeed} from './briefing-feed';

const relationship={
 same:'Same commit on this branch',ahead:'Local branch is ahead',behind:'GitHub branch is ahead',
 diverged:'The branches have diverged',different:'Different commits · ancestry unknown',
 unpublished:'This branch is only on the PC',detached:'No branch checked out on the PC',unknown:'Branch comparison unavailable',
} as const;

function localLabel(folder:ProjectSyncFolder){
 const {local}=folder;
 if(!local.head)return 'Folder unavailable';
 const branch=local.branch??'Detached checkout';
 return branch+' · '+(local.dirty===true?'uncommitted changes':local.dirty===false?'clean working tree':'working tree status unknown');
}

function githubLabel(folder:ProjectSyncFolder){
 const {github}=folder;
 if(github.status==='no-remote')return 'No Git remote configured';
 if(github.status==='not-github')return 'This folder uses a different Git host';
 if(github.status==='unavailable')return 'GitHub could not be checked';
 return relationship[github.relationship];
}

function shortened(sha:string|null){return sha?.slice(0,10)??null;}

export function ProjectSyncControl({feed,projectId,eligible}:{feed:BriefingFeed;projectId?:string;eligible:boolean}){
 const connector=feed.snapshot.connector;
 if(!eligible||!connector?.connected)return null;
 const protocol=connector.companion?.protocol??0;
 if(protocol<PROJECT_SYNC_PROTOCOL)return <p className="home-quiet">Update the Control Room app on your PC to enable project sync.</p>;
 const working=feed.working[projectId??'@sync'],notice=feed.notices[projectId??'@sync'];
 return <div className="home-card-actions">
  <button className="button secondary" type="button" disabled={working} onClick={()=>void feed.syncNow(projectId)}>{working?'Requesting sync…':projectId?'Sync project':'Sync now'}</button>
  {notice&&!projectId&&<span className={`home-notice tone-${notice.tone}`} role={notice.tone==='bad'?'alert':'status'}>{notice.message}</span>}
 </div>;
}

function SyncAge({observation,queued,offline,now}:{observation:SavedProjectSync|null;queued:boolean;offline:boolean;now:string}){
 const stale=offline||Boolean(observation&&Date.parse(now)-Date.parse(observation.checkedAt)>PROJECT_SYNC_FRESHNESS_MS);
 return <p className={stale?'home-flag tone-warn':'home-when'} role={queued?'status':undefined}>
  {queued&&(offline?'Waiting for your PC to reconnect. ':'Sync requested. ')}
  {observation?<>{stale?'Stale · ':''}Synced {relativeTime(observation.receivedAt,now)} <time dateTime={observation.checkedAt} title={observation.checkedAt}>· PC checked {relativeTime(observation.checkedAt,now)}</time></>:!queued?'No sync received yet.':null}
 </p>;
}

export function ProjectSyncSummary({tile,now}:{tile:ProjectTile;now:string}){
 const sync=tile.briefing.sync;
 if(!sync)return null;
 const folders=sync.observation?.folders??[],folder=folders[0];
 return <div className="home-section">
  {folder&&<p><strong>PC</strong> {localLabel(folder)}<br/><strong>GitHub</strong> {githubLabel(folder)}{folders.length>1?' · See all folders in project':''}</p>}
  <SyncAge {...sync} now={now} offline={tile.briefing.connector!=='online'}/>
 </div>;
}

function RepositoryStatus({folder,now}:{folder:ProjectSyncFolder;now:string}){
 const {github,local}=folder;
 const url=github.repository?`https://${github.repository}`:null;
 const target=github.defaultBranch??'default branch';
 const inclusion=github.integration==='at-default'?`Local commit matches the tip of ${target}`:github.integration==='included'?`Local commit is in ${target}`:github.integration==='not-included'?`Local commit is outside ${target}`:'Default branch comparison unavailable';
 return <section className="home-section">
  <h3>{folder.name}</h3>
  <div className="project-briefing-columns">
   <div><strong>On your PC</strong><p>{localLabel(folder)}{local.head&&<> · <code>{shortened(local.head)}</code></>}</p></div>
   <div><strong>{url?<a href={url} target="_blank" rel="noreferrer">On GitHub</a>:'On GitHub'}</strong><p>{githubLabel(folder)}{url&&github.branchHead&&<> · <a href={`${url}/commit/${github.branchHead}`} target="_blank" rel="noreferrer"><code>{shortened(github.branchHead)}</code></a></>}</p>
   {github.status==='current'&&<p>{inclusion}{url&&github.defaultHead&&<> · <a href={`${url}/commit/${github.defaultHead}`} target="_blank" rel="noreferrer"><code>{shortened(github.defaultHead)}</code></a></>}</p>}</div>
  </div>
  <div className="project-briefing-columns">
   {folder.sources.map(source=><div key={source.provider}>
    <strong>{source.provider==='codex'?'Codex':'Claude Code'}</strong>
    {source.status==='partial'&&<p className="home-flag tone-warn">History coverage is partial.</p>}
    {source.status==='unavailable'&&<p className="home-flag tone-warn">Session history unavailable.</p>}
    {source.sessions.length?<ul>{source.sessions.slice(0,4).map(session=><li key={session.id}>
     <time dateTime={session.updatedAt}>{relativeTime(session.updatedAt,now)}</time>{session.branch&&` · ${session.branch}`}{session.commit&&<> · <code>{shortened(session.commit)}</code></>} <code title={session.id}>{session.id.slice(0,12)}</code>
    </li>)}</ul>:source.status==='available'&&<p>No retained sessions found for this folder.</p>}
   </div>)}
  </div>
 </section>;
}

export function ProjectSyncDetails({tile,feed,now}:{tile:ProjectTile;feed:BriefingFeed;now:string}){
 const {sync,connector,repositories}=tile.briefing;
 if(!sync&&!repositories.length)return null;
 return <section className="project-briefing">
  <header className="project-briefing-head"><h2>PC and GitHub</h2></header>
  {sync&&<SyncAge {...sync} now={now} offline={connector!=='online'}/>}
  {sync?.observation?.folders.map(folder=><RepositoryStatus key={folder.key} folder={folder} now={now}/>)}
  <ProjectSyncControl feed={feed} projectId={tile.project.id} eligible={repositories.length>0}/>
 </section>;
}

export function ContinuationPrompt({tile}:{tile:ProjectTile}){
 const [copied,setCopied]=useState(false);
 const {report,sync}=tile.briefing;
 if(!report?.nextSteps.length)return null;
 const branches=sync?.observation?.folders.flatMap(folder=>folder.local.branch?[`${folder.name}: ${folder.local.branch} (${shortened(folder.local.head)??'commit unknown'})`]:[])??[];
 const text=[`Continue work on ${tile.project.name}.`,`Current aim: ${report.aim}`,`Recommended next step from the Control Room briefing: ${report.nextSteps[0]}`,...branches,
  'Verify the current branch, working tree, and relevant checks before acting. Surface conflicting evidence or a change of direction before changing the plan.'].join('\n');
 return <details className="home-section">
  <summary>Continuation prompt</summary>
  <textarea aria-label="Continuation prompt" readOnly value={text} rows={5} onFocus={event=>event.currentTarget.select()}/>
  <button className="text-button" type="button" onClick={async()=>{try{await navigator.clipboard.writeText(text);setCopied(true);}catch{setCopied(false);}}}>{copied?'Copied':'Copy prompt'}</button>
 </details>;
}
