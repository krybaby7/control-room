import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from './helpers/sqlite.ts';
import {workspaceFixture,projectFixture,FIXTURE_AT} from './helpers/workspace.ts';
import {loadWorkspace} from '../lib/workspace-store.ts';
import type {SqlDatabase} from '../lib/workspace-store.ts';
import {executeWorkspaceCommand} from '../lib/workspace-transaction.ts';
import {projectBriefingCommandHandlers} from '../lib/project-briefing-handler.ts';
import {changePersonalState} from '../lib/personal-repository-store.ts';
import {publishPersonalBriefing} from '../lib/personal-briefing-publication.ts';
import {readProjectBriefings} from '../lib/project-briefing-store.ts';
import {briefingFixture} from './fixtures/briefing.ts';
const now=FIXTURE_AT,id='11111111-1111-4111-8111-111111111111';
async function setup(protocol=2){
 const {db,sqlite}=database(),c={version:1 as const,ownerId:'owner-a',deviceId:'synthetic-pc',keyHash:'a'.repeat(64),siteOrigin:'https://example.chatgpt.site'};
 await loadWorkspace(db,c.ownerId,()=>workspaceFixture({projects:[projectFixture({name:'Trade Graph',personalRepositoryKeys:['repo-b']})]}),now);
 await changePersonalState(db,c,{action:'poll',companion:{protocol,kinds:['browse','analyze','brief']},repositories:[{key:'repo-b',name:'trade-graph',head:'c'.repeat(40),dirty:false,hasPreviousAnalysis:false}]},'device',now);
 await changePersonalState(db,c,{action:'brief',requestId:id,projectId:'p1',provider:'claude'},'owner',now);
 const claimed=await changePersonalState(db,c,{action:'poll',companion:{protocol,kinds:['browse','analyze','brief']}},'device',now),framing=claimed.requests[0].framing!;
 const raw=briefingFixture({},id),briefing={...raw,evidence:{...raw.evidence,framing:{workspaceRevision:framing.workspaceRevision,characters:framing.framing.trim().length,includeTaskPlan:framing.includeTaskPlan,totalMilestones:framing.totalMilestones,totalTasks:framing.totalTasks,includedMilestones:framing.milestones.length,includedTasks:framing.tasks.length}}};
 const completed=await changePersonalState(db,c,{action:'complete',requestId:id,briefing},'device',now);
 return{db,sqlite,c,completed};
}
test('retained device completion publishes without a browser and retries once',async()=>{
 const {db,sqlite,c,completed}=await setup();
 const saved=await publishPersonalBriefing(db,c,completed,id,now);
 assert.ok(saved.requests[0].consumedAt);
 assert.equal((await readProjectBriefings(db,c.ownerId)).briefings.length,1);
 await publishPersonalBriefing(db,c,completed,id,now);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM evidence_versions').get()!.n,1);
});
test('legacy client completion keeps the browser save fallback',async()=>{
 const {db,c,completed}=await setup(1);
 assert.equal((await publishPersonalBriefing(db,c,completed,id,now)).requests[0].consumedAt,undefined);
 assert.equal((await readProjectBriefings(db,c.ownerId)).briefings.length,0);
});
test('disconnect after completion revokes publication authority',async()=>{
 const {db,c,completed}=await setup();
 await changePersonalState(db,c,{action:'disconnect'},'owner',now);
 await assert.rejects(publishPersonalBriefing(db,c,completed,id,now));
 assert.equal((await readProjectBriefings(db,c.ownerId)).briefings.length,0);
});
test('a racing browser save is acknowledged without another evidence version',async()=>{
 const {db,sqlite,c,completed}=await setup();
 await executeWorkspaceCommand(c.ownerId,{protocolVersion:1,expectedRevision:1,mutationId:'synthetic-browser-save',command:{type:'project-briefing.save',projectId:'p1',briefing:completed.requests[0].briefing}},{db,now:()=>now,handlers:projectBriefingCommandHandlers});
 const saved=await publishPersonalBriefing(db,c,completed,id,now);
 assert.ok(saved.requests[0].consumedAt);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM evidence_versions').get()!.n,1);
});
test('publication appends a normal saved version to the active project briefing',async()=>{
 const {db,sqlite,c,completed}=await setup();
 await executeWorkspaceCommand(c.ownerId,{protocolVersion:1,expectedRevision:1,mutationId:'synthetic-earlier-brief',command:{type:'project-briefing.save',projectId:'p1',briefing:briefingFixture({},'22222222-2222-4222-8222-222222222222')}},{db,now:()=>now,handlers:projectBriefingCommandHandlers});
 await publishPersonalBriefing(db,c,completed,id,now);
 const saved=(await readProjectBriefings(db,c.ownerId)).briefings;
 assert.equal(saved.length,1);assert.equal(saved[0].version,2);assert.equal(saved[0].briefing.run.id,id);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM evidence_versions').get()!.n,2);
});
test('the atomic personal-row fence rejects a disconnect after prepare',async()=>{
 const {db,c,completed}=await setup();let intercepted=false;
 const racing:SqlDatabase={prepare:sql=>db.prepare(sql),batch:async statements=>{
  if(!intercepted){intercepted=true;await changePersonalState(db,c,{action:'disconnect'},'owner',now);}
  return db.batch(statements);
 }};
 await assert.rejects(publishPersonalBriefing(racing,c,completed,id,now));
 assert.ok(intercepted);
 assert.equal((await readProjectBriefings(db,c.ownerId)).briefings.length,0);
});
