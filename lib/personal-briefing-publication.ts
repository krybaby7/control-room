import {canonical,contentHash} from './canonical-json.ts';
import {RequestError} from './api-guards.ts';
import {changePersonalState,type PersonalConnectorConfiguration} from './personal-repository-store.ts';
import {PROJECT_SYNC_PROTOCOL} from '../shared/project-sync.mjs';
import {validatePersonalState,type PersonalState} from '../shared/personal-repository.mjs';
import {readCurrent,type SqlDatabase} from './workspace-store.ts';
import {executeWorkspaceCommand,mutationOutcome,type CommandHandler} from './workspace-transaction.ts';
import {projectBriefingCommandHandlers} from './project-briefing-handler.ts';
import {readProjectBriefings} from './project-briefing-store.ts';

/** Fixed server operation; a device supplies neither commands nor owner authority. */
export async function publishPersonalBriefing(db:SqlDatabase,c:PersonalConnectorConfiguration,completed:PersonalState,requestId:string,now:string):Promise<PersonalState>{
 const job=completed.requests.find(j=>j.id===requestId);
 if(!job||job.kind!=='brief'||job.status!=='completed'||!job.briefing||!job.reportSha256||job.consumedAt||!completed.connected||(completed.companion?.protocol??0)<PROJECT_SYNC_PROTOCOL)return completed;
 // Requests from older companions retain the browser save path.
 const epoch=job.connectionEpoch;
 if(epoch===undefined)return completed;
 const digest=job.reportSha256,briefing=job.briefing,projectId=job.projectId!;
 const ack=()=>changePersonalState(db,c,{action:'ack',requestId,runId:briefing.run.id,reportSha256:digest},'owner',now);
 const mutationId='personal_brief_'+await contentHash(canonical({deviceId:c.deviceId,requestId,epoch}));
 const outcome=await mutationOutcome(db,c.ownerId,mutationId);
 if(outcome.status==='committed')return ack();
 if(outcome.status==='retired')throw new RequestError('Briefing publication authority expired.',409);
 const base=projectBriefingCommandHandlers.get('project-briefing.save')!;
 const handler:CommandHandler={async prepare(context){
  const row=await context.query.get('personal_repository_state',c.deviceId);
  if(!row||await contentHash(canonical(JSON.parse(row.payload_json)))!==row.content_hash)throw new Error('Personal PC state changed.');
  const state=validatePersonalState(JSON.parse(row.payload_json)),retained=state.requests.find(j=>j.id===requestId);
  const project=context.before.workspace.projects.find(p=>p.id===projectId&&p.archivedAt===null);
  const keys=project?.personalRepositoryKeys??(project?.personalRepositoryKey?[project.personalRepositoryKey]:[]);
  if(context.before.workspace.projects.some(p=>p.id!==projectId&&(p.personalRepositoryKeys??(p.personalRepositoryKey?[p.personalRepositoryKey]:[])).some(key=>keys.includes(key))))throw new Error('Personal briefing folders are associated with another project.');
  if(!state.connected||state.epoch!==epoch||state.deviceId!==c.deviceId||(state.companion?.protocol??0)<PROJECT_SYNC_PROTOCOL||!retained||retained.kind!=='brief'||retained.status!=='completed'||!retained.claimedAt||!retained.briefing||retained.projectId!==projectId||retained.reportSha256!==digest||await contentHash(canonical(retained.briefing))!==digest||canonical(retained.briefing)!==canonical(briefing)||retained.connectionEpoch!==epoch||!project||canonical(keys)!==canonical(retained.repositoryKeys??[retained.repositoryKey])||retained.framing?.projectId!==projectId)throw new Error('Personal briefing authority changed.');
  if(retained.origin!=='owner'&&(retained.origin!=='auto'||!state.policies.some(p=>p.enabled&&p.projectId===projectId&&p.provider===retained.provider&&canonical(p.repositoryKeys??[p.repositoryKey])===canonical(keys))))throw new Error('Personal briefing policy changed.');
  const plan=await base.prepare(context);
  (plan.preconditions??=[]).push({table:'personal_repository_state',id:row.id,expectedRowRevision:row.row_revision,expectedHash:row.content_hash});
  return plan;
 }};
 // Exact immutable evidence saved by a racing browser needs acknowledgment only.
 try{return await ack();}catch{/* No exact saved result yet. */}
 for(let attempt=0;attempt<3;attempt++){
  const current=await readCurrent(db,c.ownerId,now),saved=(await readProjectBriefings(db,c.ownerId,projectId)).briefings[0];
  const command={type:'project-briefing.save',projectId,briefing,...(saved?{evidenceId:saved.evidenceId,expectedVersion:saved.version}:{})};
  try{
   const result=await executeWorkspaceCommand(c.ownerId,{protocolVersion:1,expectedRevision:current.revision,mutationId,command},{db,now:()=>now,handlers:new Map([['project-briefing.save',handler]])});
   if(result.status==='conflict')continue;
   return await ack();
  }catch(error){try{return await ack();}catch{throw error;}}
 }
 throw new RequestError('Briefing is retained. Retry publication.',503);
}
