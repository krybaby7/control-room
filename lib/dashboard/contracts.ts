import {z} from 'zod';
import {validateProjectSyncState,type ProjectSyncState} from '../../shared/project-sync.mjs';
/** Read-only owner projection of the personal PC connector (`GET /api/personal-repositories`).
 * The dashboard only displays this state; it never enqueues or claims work from here. Extra
 * fields are tolerated so the companion feature can evolve without breaking the overview. */
const stamp=z.string().min(1).max(64).refine(value=>Number.isFinite(Date.parse(value)),'Invalid timestamp.');
const providerStateSchema=z.object({ready:z.boolean(),detail:z.enum(['ready','not_installed','auth_required','unavailable'])}).passthrough();
export const personalConnectorJobSchema=z.object({
 id:z.string().min(1).max(64),kind:z.enum(['browse','analyze','cancel','ack']).or(z.string().min(1).max(32)),status:z.enum(['queued','claimed','completed','failed','cancelled']),
 createdAt:stamp,claimedAt:stamp.nullable().optional(),completedAt:stamp.nullable().optional(),expiresAt:stamp.optional(),
 projectId:z.string().min(1).max(128).optional(),repositoryKey:z.string().min(1).max(128).optional(),repositoryKeys:z.array(z.string().min(1).max(128)).max(4).optional(),provider:z.enum(['codex','claude']).optional(),requestedModel:z.string().max(128).optional(),origin:z.enum(['owner','auto']).optional(),error:z.string().max(64).optional(),
}).passthrough();
export const personalPolicySchema=z.object({repositoryKey:z.string().min(1).max(128),repositoryKeys:z.array(z.string().min(1).max(128)).max(4).optional(),projectId:z.string().min(1).max(128),provider:z.enum(['codex','claude']),enabled:z.boolean(),minIntervalMinutes:z.number().int().min(1).max(10080),updatedAt:stamp,lastBriefAt:stamp.nullable(),lastAttemptAt:stamp.nullable().optional()}).passthrough();
const completedBriefingSchema=z.object({requestId:z.string().min(1).max(64),projectId:z.string().min(1).max(128),briefing:z.unknown(),briefingSha256:z.string().regex(/^[a-f0-9]{64}$/u)}).passthrough();
const companionSchema=z.object({protocol:z.number().int().min(0).max(255).nullable(),kinds:z.array(z.enum(['browse','analyze','brief'])).max(3),legacy:z.boolean(),release:z.string().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/u).optional(),lastSeenAt:stamp.nullable()}).strict();
export const personalConnectorViewSchema=z.object({
 configured:z.literal(true),deviceId:z.string().min(1).max(128),connected:z.boolean(),online:z.boolean(),lastSeenAt:stamp.nullable(),
 companion:companionSchema.nullable().optional(),
 providers:z.object({codex:providerStateSchema,claude:providerStateSchema}).passthrough(),
 repositories:z.array(z.object({key:z.string().min(1).max(128),name:z.string().min(1).max(100),head:z.string().min(1).max(64),dirty:z.boolean(),hasPreviousAnalysis:z.boolean()}).passthrough()).max(16),
 jobs:z.array(personalConnectorJobSchema),
 projectSync:z.custom<ProjectSyncState>(value=>{try{validateProjectSyncState(value);return true;}catch{return false;}}).optional(),
 policies:z.array(personalPolicySchema).max(16).optional(),completedBriefing:completedBriefingSchema.nullable().optional(),
}).passthrough();
export type PersonalConnectorView=z.infer<typeof personalConnectorViewSchema>;
export type PersonalConnectorJob=z.infer<typeof personalConnectorJobSchema>;
export type PersonalPolicy=z.infer<typeof personalPolicySchema>;
export const unconfiguredConnectorSchema=z.object({configured:z.literal(false)}).passthrough();
