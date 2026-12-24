/**
 * The job registry: every class in app/Jobs (port/manifest/jobs.json), and where its
 * port lives. A job is ported when `jobModules` has a loader for it and the module
 * exports a class named after the PHP class (`export class SendNtfy extends Job`) that
 * isn't wrapped in notPorted. To port one: create `jobs/<Name>.ts` and add one line to
 * `jobModules`.
 *
 *   import { jobManifest, isJobPorted } from '@/server/jobs';
 *   await isJobPorted('App\\Jobs\\SendNtfy');
 *
 * The worker restores queued jobs through these loaders (registerPhpClassLoaders), so a
 * job pushed by one process can be run by another that hasn't imported it yet.
 */
import { isNotPorted } from '@/server/http/types';
import { registerPhpClassLoaders, type PhpClass } from '@/server/queue/serialize';

export interface JobManifestEntry {
    class: string;
    queued: boolean;
    unique: boolean;
    tries: number | null;
    timeout: number | null;
    backoff: number | number[] | null;
    uniqueFor: number | null;
}

/** port/manifest/jobs.json, condensed. */
export const jobManifest: JobManifestEntry[] = [
    { class: 'App\\Jobs\\AdvanceIntegrationOperation', queued: true, unique: false, tries: 1, timeout: 120, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\AdvanceTailnetChange', queued: true, unique: false, tries: 1, timeout: 120, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\ApplyMachinePolicy', queued: true, unique: false, tries: 1, timeout: null, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\CheckMachineUpdates', queued: true, unique: false, tries: 1, timeout: null, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\ClearMachineData', queued: true, unique: false, tries: 3, timeout: 1800, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\DeleteLogLines', queued: true, unique: false, tries: 3, timeout: 1800, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\DeliverIntegrationEvent', queued: true, unique: false, tries: 1, timeout: 90, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\DiagnoseFix', queued: true, unique: false, tries: 1, timeout: 150, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\FinishAppCopiesStep', queued: true, unique: false, tries: 1, timeout: 120, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\HandleSlackRequest', queued: false, unique: false, tries: null, timeout: null, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\ImportRailwayTemplate', queued: true, unique: false, tries: 1, timeout: 120, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\MoveImport', queued: true, unique: false, tries: 1, timeout: 80, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\OpenAgentPullRequest', queued: true, unique: false, tries: 1, timeout: 300, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\PointCloudflareDomains', queued: true, unique: false, tries: 1, timeout: 120, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\PushGrafanaMetrics', queued: true, unique: false, tries: 1, timeout: 30, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\ReadImport', queued: true, unique: false, tries: 1, timeout: 300, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\RecordQueueHeartbeat', queued: true, unique: true, tries: null, timeout: null, backoff: null, uniqueFor: 1800 },
    { class: 'App\\Jobs\\RedeployImageApp', queued: true, unique: false, tries: 1, timeout: 120, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\RefreshRailwayService', queued: true, unique: false, tries: 1, timeout: 120, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\ResendMachineSettings', queued: true, unique: false, tries: 1, timeout: null, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\RunN8nWorkflow', queued: true, unique: false, tries: 1, timeout: 75, backoff: null, uniqueFor: null },
    { class: 'App\\Jobs\\SendNtfy', queued: true, unique: false, tries: 3, timeout: null, backoff: [10, 60], uniqueFor: null },
    { class: 'App\\Jobs\\SyncGitLabHooks', queued: true, unique: false, tries: 3, timeout: null, backoff: 60, uniqueFor: null },
    { class: 'App\\Jobs\\SyncRailwayServices', queued: true, unique: true, tries: 1, timeout: 300, backoff: null, uniqueFor: 600 },
    { class: 'App\\Jobs\\WriteMachineReadme', queued: true, unique: true, tries: 1, timeout: 150, backoff: null, uniqueFor: 300 },
];

/**
 * phpClass -> module. ONE LINE PER PORTED JOB, e.g.
 *   'App\\Jobs\\SendNtfy': () => import('./SendNtfy'),
 */
export const jobModules: Record<string, () => Promise<Record<string, unknown>>> = {
    'App\\Jobs\\AdvanceIntegrationOperation': () => import('./AdvanceIntegrationOperation'),
    'App\\Jobs\\AdvanceTailnetChange': () => import('./AdvanceTailnetChange'),
    'App\\Jobs\\ApplyMachinePolicy': () => import('./ApplyMachinePolicy'),
    'App\\Jobs\\CheckMachineUpdates': () => import('./CheckMachineUpdates'),
    'App\\Jobs\\ClearMachineData': () => import('./ClearMachineData'),
    'App\\Jobs\\DeleteLogLines': () => import('./DeleteLogLines'),
    'App\\Jobs\\DeliverIntegrationEvent': () => import('./DeliverIntegrationEvent'),
    'App\\Jobs\\DiagnoseFix': () => import('./DiagnoseFix'),
    'App\\Jobs\\FinishAppCopiesStep': () => import('./FinishAppCopiesStep'),
    'App\\Jobs\\MoveImport': () => import('./MoveImport'),
    'App\\Jobs\\OpenAgentPullRequest': () => import('./OpenAgentPullRequest'),
    'App\\Jobs\\HandleSlackRequest': () => import('./HandleSlackRequest'),
    'App\\Jobs\\ImportRailwayTemplate': () => import('./ImportRailwayTemplate'),
    'App\\Jobs\\PointCloudflareDomains': () => import('./PointCloudflareDomains'),
    'App\\Jobs\\ReadImport': () => import('./ReadImport'),
    'App\\Jobs\\RecordQueueHeartbeat': () => import('./RecordQueueHeartbeat'),
    'App\\Jobs\\PushGrafanaMetrics': () => import('./PushGrafanaMetrics'),
    'App\\Jobs\\RedeployImageApp': () => import('./RedeployImageApp'),
    'App\\Jobs\\RefreshRailwayService': () => import('./RefreshRailwayService'),
    'App\\Jobs\\ResendMachineSettings': () => import('./ResendMachineSettings'),
    'App\\Jobs\\RunN8nWorkflow': () => import('./RunN8nWorkflow'),
    'App\\Jobs\\SendNtfy': () => import('./SendNtfy'),
    'App\\Jobs\\SyncGitLabHooks': () => import('./SyncGitLabHooks'),
    'App\\Jobs\\SyncRailwayServices': () => import('./SyncRailwayServices'),
    'App\\Jobs\\WriteMachineReadme': () => import('./WriteMachineReadme'),
};

export function jobBasename(phpClass: string): string {
    return phpClass.slice(phpClass.lastIndexOf('\\') + 1);
}

/** The job class for a PHP class name, or null when not ported. */
export async function loadJobClass(phpClass: string): Promise<PhpClass | null> {
    const load = jobModules[phpClass];
    if (!load) return null;
    const mod = await load();
    const cls = mod[jobBasename(phpClass)];
    if (typeof cls !== 'function' || isNotPorted(cls)) return null;
    return cls as PhpClass;
}

export async function isJobPorted(phpClass: string): Promise<boolean> {
    return (await loadJobClass(phpClass)) !== null;
}

registerPhpClassLoaders(Object.fromEntries(jobManifest.map((j) => [j.class, async () => (await loadJobClass(j.class)) ?? undefined])));
