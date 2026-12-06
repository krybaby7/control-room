export type SyncProvider='codex'|'claude';
export interface ProjectSyncSession {id:string;updatedAt:string;branch:string|null;commit:string|null;lastCheckpointAt:string|null}
export interface ProjectSyncSource {provider:SyncProvider;status:'available'|'partial'|'unavailable';sessions:ProjectSyncSession[]}
export interface SyncLocal {branch:string|null;head:string|null;dirty:boolean|null}
export interface SyncGitHub {
 status:'current'|'unavailable'|'not-github'|'no-remote';
 repository:string|null;branchHead:string|null;defaultBranch:string|null;defaultHead:string|null;
 relationship:'same'|'ahead'|'behind'|'diverged'|'unpublished'|'detached'|'different'|'unknown';
 integration:'at-default'|'included'|'not-included'|'unknown';
}
export interface ProjectSyncFolder {key:string;name:string;local:SyncLocal;github:SyncGitHub;sources:ProjectSyncSource[]}
export interface ProjectSyncObservation {projectId:string;checkedAt:string;folders:ProjectSyncFolder[]}
export interface SavedProjectSync extends ProjectSyncObservation {requestId:string;receivedAt:string}
export interface ProjectSyncScope {projectId:string;repositoryKeys:string[]}
export interface ProjectSyncTarget extends ProjectSyncScope {requestId:string}
export interface ProjectSyncState {targets:ProjectSyncTarget[];observations:SavedProjectSync[]}
export const PROJECT_SYNC_PROTOCOL:2;
export const PROJECT_SYNC_FRESHNESS_MS:number;
export function validateProjectSyncObservation(value:unknown):ProjectSyncObservation;
export function validateProjectSyncState(value:unknown):ProjectSyncState;
export function sameSyncFolders(left:readonly string[]|null|undefined,right:readonly string[]|null|undefined):boolean;
