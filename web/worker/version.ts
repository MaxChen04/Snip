/**
 * The Worker's version; the engine compares the deployed value against `cloud.workerVersion` (contracts §5.4).
 * Bump it whenever `web/worker` or the schema changes in a way the client can observe.
 */
export const WORKER_VERSION = "1.5.0"
