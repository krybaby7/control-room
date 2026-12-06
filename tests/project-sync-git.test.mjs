import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createProjectSyncGitReader,readProjectSyncGit} from '../companion/project-sync-git.mjs';

const git=(root,...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'sync-git-'));t.after(()=>rm(root,{recursive:true,force:true}));
 git(root,'init','-b','main');git(root,'config','user.name','Fixture');git(root,'config','user.email','fixture@example.invalid');
 await writeFile(path.join(root,'file'),'one');git(root,'add','.');git(root,'commit','-m','one');
 const first=git(root,'rev-parse','HEAD');await writeFile(path.join(root,'file'),'two');git(root,'commit','-am','two');const second=git(root,'rev-parse','HEAD');
 git(root,'remote','add','origin','git@github.com:example/project.git');return {root,key:'fixture',name:'fixture',first,second};
}
function reader(refs){return createProjectSyncGitReader({readGithub:async()=>{throw new Error('Fixture GitHub unavailable');},runGit:async(root,args,options,real)=>args[0]==='ls-remote'?(typeof refs==='function'?refs(args):refs):real(root,args,options)});}
const refs=(branch,head,main)=>`ref: refs/heads/main\tHEAD\n${main}\tHEAD\n${main}\trefs/heads/main\n${head}\trefs/heads/${branch}\n`;
test('reports dirty independently from equal GitHub branch and default inclusion',async t=>{
 const repo=await fixture(t);git(repo.root,'checkout','-b','feature');await writeFile(path.join(repo.root,'untracked'),'dirty');
 const result=await reader(refs('feature',repo.second,repo.first))(repo);
 assert.deepEqual(result.local,{branch:'feature',head:repo.second,dirty:true});
 assert.deepEqual(result.github,{status:'current',repository:'github.com/example/project',branchHead:repo.second,defaultBranch:'main',defaultHead:repo.first,relationship:'same',integration:'not-included'});
 assert.deepEqual(result.worktrees,[repo.root.replaceAll('\\','/')]);
});
test('derives ahead, behind, diverged and default inclusion from actual local graph',async t=>{
 const repo=await fixture(t);git(repo.root,'checkout','-b','feature');
 assert.equal((await reader(refs('feature',repo.first,repo.second))(repo)).github.relationship,'ahead');
 git(repo.root,'reset','--hard',repo.first);
 const behind=await reader(refs('feature',repo.second,repo.second))(repo);assert.equal(behind.github.relationship,'behind');assert.equal(behind.github.integration,'included');
 await writeFile(path.join(repo.root,'other'),'fork');git(repo.root,'add','.');git(repo.root,'commit','-m','fork');
 assert.equal((await reader(refs('feature',repo.second,repo.second))(repo)).github.relationship,'diverged');
});
test('does not infer ancestry from unavailable objects and identifies unpublished branches',async t=>{
 const repo=await fixture(t);git(repo.root,'checkout','-b','feature');const absent='a'.repeat(40);
 const unknown=await reader(refs('feature',absent,absent))(repo);assert.equal(unknown.github.relationship,'different');assert.equal(unknown.github.integration,'unknown');
 assert.equal((await reader(refs('main',repo.second,repo.second))(repo)).github.relationship,'unpublished');
});
test('reports detached state and absolute worktree paths',async t=>{
 const repo=await fixture(t),linked=path.join(repo.root,'linked');git(repo.root,'worktree','add','--detach',linked,repo.first);git(repo.root,'checkout','--detach',repo.second);
 const result=await reader(refs('main',repo.second,repo.second))(repo);assert.equal(result.local.branch,null);assert.equal(result.github.relationship,'detached');assert.equal(result.github.integration,'at-default');
 assert.deepEqual(new Set(result.worktrees),new Set([repo.root,linked].map(p=>p.replaceAll('\\','/'))));
});
test('unavailable remote never promotes stale tracking refs to current observations',async t=>{
 const repo=await fixture(t);git(repo.root,'update-ref','refs/remotes/origin/main',repo.second);
 const result=await reader(()=>{throw new Error('private token and path');})(repo);
 assert.equal(result.github.status,'unavailable');assert.equal(result.github.branchHead,null);assert.equal(result.github.relationship,'unknown');assert.ok(!JSON.stringify(result.github).includes(repo.root));
});
test('only canonical GitHub origin triggers remote operation',async t=>{
 const repo=await fixture(t);let calls=0;const read=reader(args=>{calls++;assert.deepEqual(args,['ls-remote','--symref','https://github.com/example/project.git','HEAD','refs/heads/main']);return refs('main',repo.second,repo.second);});
 await read(repo);assert.equal(calls,1);
 for(const remote of ['https://github.com.evil.test/example/project.git','https://token@github.com/example/project.git','file:///private/repo']){git(repo.root,'remote','set-url','origin',remote);assert.equal((await read(repo)).github.status,'not-github');}
 git(repo.root,'remote','remove','origin');assert.equal((await readProjectSyncGit(repo)).github.status,'no-remote');assert.equal(calls,1);
});
test('uses authenticated read-only fallback when anonymous refs are unavailable',async t=>{
 const repo=await fixture(t);let calls=0;
 const read=createProjectSyncGitReader({runGit:async(root,args,options,real)=>{if(args[0]==='ls-remote')throw new Error('Unavailable');return real(root,args,options);},readGithub:async(repository,branch)=>{calls++;assert.equal(repository,'example/project');assert.equal(branch,'main');return {branchHead:repo.second,defaultBranch:'main',defaultHead:repo.second};}});
 const result=await read(repo);assert.equal(calls,1);assert.equal(result.github.status,'current');assert.equal(result.github.relationship,'same');
});
test('classifies unrelated complete histories separately and preserves abort',async t=>{
 const repo=await fixture(t);git(repo.root,'checkout','--orphan','other');git(repo.root,'add','.');git(repo.root,'commit','-m','unrelated');
 assert.equal((await reader(refs('other',repo.second,repo.second))(repo)).github.relationship,'different');
 const controller=new AbortController();controller.abort();await assert.rejects(()=>readProjectSyncGit(repo,{signal:controller.signal}),{name:'AbortError'});
});
test('does not infer negative ancestry across shallow history boundaries',async t=>{
 const repo=await fixture(t);git(repo.root,'checkout','-b','feature');
 const read=createProjectSyncGitReader({runGit:async(root,args,options,real)=>{
  if(args[0]==='ls-remote')return refs('feature',repo.first,repo.first);
  if(args.join(' ')==='rev-parse --is-shallow-repository')return 'true\n';
  if(args[0]==='merge-base'){const error=new Error('Boundary');error.code=1;throw error;}
  return real(root,args,options);
 }});
 const result=await read(repo);assert.equal(result.github.relationship,'different');assert.equal(result.github.integration,'unknown');
});
test('includes dirty submodule files in local dirty observation',async t=>{
 const repo=await fixture(t),source=await fixture(t);
 git(repo.root,'-c','protocol.file.allow=always','submodule','add',source.root,'module');git(repo.root,'commit','-m','add synthetic submodule');
 const head=git(repo.root,'rev-parse','HEAD');await writeFile(path.join(repo.root,'module','file'),'dirty submodule');
 const result=await reader(refs('main',head,head))(repo);assert.equal(result.local.dirty,true);assert.equal(result.github.relationship,'same');
});
