/**
 * App\Support\Machines\DiskUsage (app/Support/Machines/DiskUsage.php): what is using a
 * machine's disk (a `disk_usage` job), and what is safe to clear.
 */
import { __ } from '@/server/laravel/translator';
import { McpContext } from '@/server/mcp/McpContext';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';

type Bag = Record<string, unknown>;

const isBag = (v: unknown): v is Bag => v !== null && typeof v === 'object' && !Array.isArray(v);
const isList = (v: unknown): v is unknown[] => Array.isArray(v) || isBag(v);
const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : isBag(v) ? Object.values(v) : []);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

export class DiskUsage {
    static readonly phpClass = 'App\\Support\\Machines\\DiskUsage';

    static readonly TIMEOUT = 120;

    static async unavailable(machine: Machine): Promise<string | null> {
        if (!DaemonJobQueue.canScanDisk(machine)) {
            return 'Its ServerOS daemon is too old to say what’s using the disk. Update it from the machine’s page first.';
        }

        return DaemonJobQueue.make().unavailable(machine);
    }

    static async latest(machine: Machine): Promise<DaemonJob | null> {
        return DaemonJob.query().where('machine_id', machine.id).where('kind', 'disk_usage').latest().first();
    }

    static async present(job: DaemonJob): Promise<Bag> {
        const result: Bag = isBag(job.result) ? (job.result as Bag) : {};
        const dirs = values(result.dirs).filter((dir): dir is { path: string; bytes: number } => isBag(dir) && typeof dir.path === 'string' && isInt(dir.bytes));
        const docker = values(result.docker).filter((row): row is Bag => isList(row)) as Bag[];
        const empty = Array.isArray(job.result) ? job.result.length === 0 : Object.keys(result).length === 0;

        const cleanup = empty || (await MachinePolicies.for(await job.related<Machine>('machine'))).docker_cleanup;

        return {
            jobId: job.id,
            state: job.isStale() ? 'stale' : job.state,
            finished: McpContext.FINISHED.includes(job.state),
            error: job.error ?? null,
            scannedAt: job.finished_at?.toIso8601String() ?? null,
            path: result.path ?? null,
            total: result.total ?? null,
            used: result.used ?? null,
            available: result.available ?? null,
            partial: Boolean(result.partial ?? false) && result.partial !== '0',
            dirs: dirs.map((dir) => ({ path: dir.path, bytes: dir.bytes })),
            journal: isInt(result.journal) ? result.journal : null,
            docker,
            suggestions: empty ? [] : DiskUsage.suggestions(dirs, result.journal ?? null, cleanup ? docker : []),
        };
    }

    private static suggestions(dirs: { path: string; bytes: number }[], journal: unknown, docker: Bag[]): { title: string; detail: string; command: string | null }[] {
        const size = (path: string): number => dirs.find((dir) => dir.path === path)?.bytes ?? 0;
        const out: { title: string; detail: string; command: string | null }[] = [];

        if (isInt(journal) && journal >= 500 * 1024 * 1024) {
            out.push({
                title: __('The system journal takes :size', { size: WorkspaceHealth.bytes(journal) }),
                detail: __('Old journal entries are safe to drop. This keeps the newest 200 MB.'),
                command: 'journalctl --vacuum-size=200M',
            });
        }

        const reclaim = docker
            .filter((row) => typeof row.reclaimable === 'string' && !row.reclaimable.startsWith('0B'))
            .map((row) => `${String(row.kind ?? '')}: ${String(row.reclaimable).replace(/\s*\(.*$/s, '')}`);
        if (reclaim.length > 0) {
            out.push({
                title: __('Docker could reclaim space'),
                detail: __(':list. This removes images no container uses, stopped containers, unused networks and the build cache. Volumes are kept.', { list: reclaim.join(', ') }),
                command: 'docker system prune -a',
            });
        }

        if (size('/var/cache/apt') >= 200 * 1024 * 1024) {
            out.push({
                title: __('The package cache takes :size', { size: WorkspaceHealth.bytes(size('/var/cache/apt')) }),
                detail: __('Downloaded packages that are already installed. Safe to clear.'),
                command: 'apt-get clean',
            });
        }

        const data: [string, string][] = [
            ['/var/lib/postgresql', 'Postgres'],
            ['/var/lib/mysql', 'MySQL'],
            ['/var/lib/mongodb', 'MongoDB'],
            ['/var/lib/docker/volumes', 'Docker volumes'],
        ];
        for (const [path, what] of data) {
            if (size(path) >= 1024 * 1024 * 1024) {
                out.push({
                    title: __(':what data takes :size', { what, size: WorkspaceHealth.bytes(size(path)) }),
                    detail: __('Usually a table that grows without limit, like logs or events. Find it and prune old rows rather than deleting files here.'),
                    command: null,
                });
            }
        }

        const logs = size('/var/log') - (isInt(journal) ? journal : 0);
        if (logs >= 1024 * 1024 * 1024) {
            out.push({
                title: __('Log files in /var/log take :size', { size: WorkspaceHealth.bytes(logs) }),
                detail: __('Check logrotate covers whatever writes them, and remove old rotated files (*.gz, *.1).'),
                command: null,
            });
        }

        return out;
    }
}
