// Store layer barrel (DESIGN.md §10 Task D).
export { createHostPort, HostPortError, errorCode, errorMessage } from './host-adapter';
export { createFileBackend, FileBackendError } from './file-backend';
export type { FileBackendOptions, FileErrorCode } from './file-backend';
export { createChunkedStorage, projKey, diagKey } from './storage';
export { readSidecar, writeSidecar, writeSidecarMerged, sidecarPathFor, stateOfSidecar } from './sidecar';
export { createAnnotationStore } from './sync';
export { createProposalService } from './proposals';
export { createSettingsStore, sanitizeSettings, DEFAULT_SETTINGS } from './settings';
