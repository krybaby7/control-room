import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProjectSyncGitReader} from '../companion/project-sync-git.mjs';
import {createProjectSyncRuntime} from '../companion/project-sync-runtime.mjs';

const requestId='362a241a-8d92-4bdd-9da8-1d64321325e5';
const target={projectId:'project-a',repositoryKeys:['folder-a'],requestId};
const repository={key:'folder-a',name:'Repo',root:'C:/unpublished/private/root'};
const sha='a'.repeat(40);
const initial=Date.parse('2026-12-06T08:00:00.000Z');
const github={status:'current',repository:'github.com/example/repo',branchHead:sha,defaultBranch:'main',defaultHead:sha,relationship:'same',integration:'at-default'};

test('a missed upload survives restart, retries unchanged and reports a later session checkpoint once',async t=>{
 const stateDirectory=await mkdtemp(join(tmpdir(),'project-sync-'));
 t.after(()=>rm(stateDirectory,{recursive:true,force:true}));
 let clock=initial,observed=0,checkpoint=null;
 const scan=async()=>new Map([['folder-a',[
  {provider:'codex',status:'available',sessions:[{id:'session1',updatedAt:checkpoint??new Date(initial).toISOString(),branch:'main',commit:sha,lastCheckpointAt:checkpoint}]},
  {provider:'claude',status:'available',sessions:[]},
 ]]]);
 const deliveries=[],wake=[];
 const options={stateDirectory,index:{scan},observe:async()=>{observed++;return {local:{branch:'main',head:sha,dirty:false},github,worktrees:[repository.root]};},now:()=>clock,onBriefingCheck:id=>wake.push(id)};
 const first=createProjectSyncRuntime({...options,send:async body=>{deliveries.push(body);throw new Error('offline');}});
 await first.update([target],[repository]);
 assert.equal(deliveries.length,1);
 assert.doesNotMatch(JSON.stringify(deliveries[0]),/private|worktrees/u);

 const second=createProjectSyncRuntime({...options,send:async body=>{deliveries.push(body);return {ok:true};}});
 await second.update([target],[repository]);
 assert.equal(deliveries.length,2);
 assert.deepEqual(deliveries[1],deliveries[0]);
 assert.deepEqual(wake,['project-a']);
 clock+=31_000;checkpoint=new Date(clock).toISOString();
 await second.update([target],[repository]);
 assert.equal(deliveries.length,3);
 assert.equal(deliveries[2].observation.folders[0].sources[0].sessions[0].lastCheckpointAt,checkpoint);
 clock+=31_000;
 await second.update([target],[repository]);
 assert.equal(deliveries.length,3);
 assert.deepEqual(wake,['project-a','project-a']);
 assert.ok(observed>=2);
});

test('the Git reader publishes a canonical GitHub identity that the runtime accepts',async t=>{
 const stateDirectory=await mkdtemp(join(tmpdir(),'project-sync-git-wire-'));
 t.after(()=>rm(stateDirectory,{recursive:true,force:true}));
 const observe=createProjectSyncGitReader({runGit:async (_root,args)=>{
  switch(args[0]){
   case 'symbolic-ref':return 'main\n';
   case 'rev-parse':return args[1]==='--verify'?sha+'\n':'false\n';
   case 'status':case 'worktree':return '';
   case 'config':return 'https://github.com/example/repo.git\n';
   case 'ls-remote':return 'ref: refs/heads/main\tHEAD\n'+sha+'\tHEAD\n'+sha+'\trefs/heads/main\n';
   default:throw new Error('Unexpected Git request '+args[0]);
  }
 }});
 const results=[];
 const runtime=createProjectSyncRuntime({stateDirectory,observe,now:()=>initial,
  index:{scan:async()=>new Map()},send:async result=>{results.push(result);return {ok:true};}});
 await runtime.update([target],[repository]);
 assert.equal(results[0].observation.folders[0].github.repository,'github.com/example/repo');
 assert.equal(results[0].observation.folders[0].github.relationship,'same');
});
