import assert from 'node:assert/strict';
import test from 'node:test';
import {database} from './helpers/sqlite.ts';
import {workspaceFixture,projectFixture} from './helpers/workspace.ts';
import {loadWorkspace,readCurrent} from '../lib/workspace-store.ts';
import {handlePersonalRepositoryHttp} from '../lib/personal-repository-http.ts';
import {personalConnectorViewSchema} from '../lib/dashboard/contracts.ts';
import type {ProjectSyncTarget} from '../shared/project-sync.mjs';
import {contentHash} from '../lib/canonical-json.ts';
import {validateProjectSyncObservation} from '../shared/project-sync.mjs';
import {initialPersonalState,parseDeviceAction,parseOwnerAction,transitionPersonalState} from '../shared/personal-repository.mjs';

const now='2026-12-06T10:00:00.000Z';
const requestId='362a241a-8d92-4bdd-9da8-1d64321325e5';
const head='a'.repeat(40);
const folder={
 key:'folder-a',name:'Repository',local:{head,branch:'main',dirty:true},
 github:{status:'current',repository:'github.com/example/repo',branchHead:head,defaultBranch:'main',defaultHead:head,relationship:'same',integration:'at-default'},
 sources:[{provider:'codex',status:'available',sessions:[{id:'session-a',updatedAt:now,branch:'main',commit:head,lastCheckpointAt:null}]},{provider:'claude',status:'unavailable',sessions:[]}],
};
const observation={projectId:'project-a',checkedAt:now,folders:[folder]};
test('a bounded observation retains provenance and rejects raw data and untrusted URLs',()=>{
 assert.deepEqual(validateProjectSyncObservation(observation),observation);
 assert.throws(()=>validateProjectSyncObservation({...observation,raw:'transcript'}));
 assert.throws(()=>validateProjectSyncObservation({...observation,folders:[{...folder,worktrees:['C:/private']}]}));
 assert.throws(()=>validateProjectSyncObservation({...observation,folders:[{...folder,github:{...folder.github,repository:'github.com/owner/repo?token=hide'}}]}));
 assert.throws(()=>validateProjectSyncObservation({...observation,folders:[{...folder,sources:[folder.sources[0],folder.sources[0]]}]}));
});

test('sync activation takes server-projected targets, then accepts only the current scoped request',()=>{
 const start=initialPersonalState('personal-pc');
 const owner=parseOwnerAction({action:'sync-now',requestId});
 const targets=[{projectId:'project-a',repositoryKeys:['folder-a']}];
 const granted=transitionPersonalState(start,owner,now,'owner',{syncTargets:targets});
 assert.deepEqual(granted.projectSync?.targets,[{...targets[0],requestId}]);
 const delivery=parseDeviceAction({action:'sync-observation',requestId,observation});
 assert.throws(()=>transitionPersonalState(granted,delivery,now,'device'));
 const pc=transitionPersonalState(granted,{action:'poll',companion:{protocol:2,kinds:['browse','analyze','brief']}},now,'device');
 const observed=transitionPersonalState(pc,delivery,now,'device',{syncTargets:targets});
 assert.deepEqual(observed.projectSync?.observations,[{...observation,requestId,receivedAt:now}]);
 assert.deepEqual(transitionPersonalState(observed,delivery,'2026-12-06T10:01:00.000Z','device',{syncTargets:targets}).projectSync,observed.projectSync);
 assert.throws(()=>transitionPersonalState(observed,delivery,now,'device',{syncTargets:[{projectId:'project-a',repositoryKeys:['other-folder']}]}));
 assert.throws(()=>parseOwnerAction({...owner,repositoryKeys:['owner-cannot-supply-remote-input']}));
});

test('HTTP sync grants every mapped project, rejects an unmapped folder and survives a lost response',async()=>{
 const {db}=database(),origin='https://fixture.chatgpt.site',ownerId='owner-a',key='x'.repeat(43);
 const configuration=JSON.stringify({version:1,ownerId,deviceId:'fixture-pc',keyHash:await contentHash(key),siteOrigin:origin});
 const deps={db,configuration,ownerId,now:()=>now};
 await loadWorkspace(db,ownerId,()=>workspaceFixture({projects:[
  projectFixture({id:'project-a',personalRepositoryKeys:['folder-a']}),
  projectFixture({id:'project-b',personalRepositoryKeys:['folder-b']}),
 ]}),now);
 const proxy=(actor:'owner'|'device',action?:unknown)=>handlePersonalRepositoryHttp(new Request(origin+'/api/personal-repositories'+(actor==='device'?'/device':''),{
  ...(action?{method:'POST',body:JSON.stringify(action)}:{}),
  headers:{'content-type':'application/json',...(actor==='owner'?{origin}:{authorization:'Bearer '+key})},
 }),actor,deps);
 const hello={action:'poll',companion:{protocol:2,kinds:['browse','analyze','brief']},repositories:[
  {key:'folder-a',name:'Repo A',head,dirty:false,hasPreviousAnalysis:false},
  {key:'folder-b',name:'Repo B',head,dirty:false,hasPreviousAnalysis:false},
 ]};
 assert.equal((await proxy('device',hello)).status,200);
 assert.equal((await proxy('device',{action:'sync-now',requestId})).status,400);
 assert.equal((await proxy('owner',{action:'sync-now',requestId})).status,200);
 const claim=await (await proxy('device',hello)).json() as {projectSyncTargets:ProjectSyncTarget[]};
 assert.deepEqual(claim.projectSyncTargets,[
  {projectId:'project-a',repositoryKeys:['folder-a'],requestId},
  {projectId:'project-b',repositoryKeys:['folder-b'],requestId},
 ]);
 assert.equal((await proxy('device',{action:'sync-observation',requestId,observation:{...observation,projectId:'project-b'}})).status,409);
 const evidence={action:'sync-observation',requestId,observation};
 assert.equal((await proxy('device',evidence)).status,200);
 assert.equal((await proxy('device',evidence)).status,200);
 const owner=personalConnectorViewSchema.parse(await (await proxy('owner')).json());
 assert.equal(owner.projectSync?.observations.length,1);
 assert.equal(owner.projectSync?.observations[0].receivedAt,now);
 assert.equal(owner.jobs.length,0);
 assert.equal((await readCurrent(db,ownerId,now)).revision,1);
});
