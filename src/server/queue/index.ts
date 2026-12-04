/**
 * Background work, Laravel-shaped. Import from here:
 *
 *   import { Job, dispatch, dispatchSync, Queue, Bus } from '@/server/queue';
 *
 *   export class ReadImport extends Job {
 *       static override phpClass = 'App\\Jobs\\ReadImport';
 *       override tries = 1;
 *       override timeout = 300;
 *       constructor(public importId: number) { super(); }
 *       override async handle() { ... }
 *   }
 *   await ReadImport.dispatch(import.id);
 *
 * See Job.ts (base class), Bus.ts (dispatching), QueueManager.ts (connections + fake),
 * Worker.ts (queue:work), payload.ts / serialize.ts (what's stored in `jobs`).
 */
export { Job, PendingDispatch, shouldQueue, isJob, type DelayValue, type JobConstructor } from './Job';
export { Bus, Dispatcher, dispatch, dispatchSync, terminating, runTerminatingCallbacks } from './Bus';
export { Queue, QueueManager, QueueFake, type JobRef, type PushedCallback } from './QueueManager';
export { Worker, defaultWorkerOptions, calculateBackoff, MaxAttemptsExceededException, TimeoutExceededException, type WorkerOptions } from './Worker';
export { QueueJobHandle, QueueEvents } from './QueueJob';
export { SyncQueue, DatabaseQueue, DatabaseJob, DeferredQueue, FailoverQueue, NullQueue, RedisQueue, RedisJob, SyncJob, type QueueConnection } from './connections';
export { FailedJobs } from './FailedJobs';
export { UniqueLock } from './UniqueLock';
export { createPayload, type JobPayload } from './payload';
export { serializeObject, unserializeObject, registerPhpClass, registerPhpClassLoaders, resolvePhpClass } from './serialize';
