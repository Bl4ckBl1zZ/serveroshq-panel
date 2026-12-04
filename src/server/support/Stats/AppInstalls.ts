/**
 * App\Support\Stats\AppInstalls (app/Support/Stats/AppInstalls.php): which apps were installed
 * from the library since a date, for the admin Stats. PHP groups in SQL; here the rows are
 * grouped in memory, which gives the same numbers and order.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { AppInstall } from '@/server/models/AppInstall';
import { DaemonJob } from '@/server/models/DaemonJob';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';

export interface AppInstallRow {
    slug: string;
    name: string;
    icon: string | null;
    category: string | null;
    installs: number;
    workspaces: number;
    succeeded: number;
    failed: number;
    last: string | null;
}

const stamp = (value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    if (value instanceof Date) return 'toDateTimeString' in value ? (value as Carbon).toDateTimeString() : value.toISOString().slice(0, 19).replace('T', ' ');
    return String(value);
};

export class AppInstalls {
    static async summary(since: Carbon): Promise<{ total: number; workspaces: number; allTime: number; since: string | null; rows: AppInstallRow[] }> {
        const installs = await AppInstall.query().where('created_at', '>=', since).get();
        const jobIds = [...new Set(installs.map((i) => i.daemon_job_id).filter((id): id is string => typeof id === 'string'))];
        const states = new Map<string, string>();
        if (jobIds.length > 0) for (const job of await DaemonJob.query().whereIn('id', jobIds).get()) states.set(job.id, job.state);

        const groups = new Map<string, { installs: number; workspaces: Set<number>; succeeded: number; failed: number; last: string | null }>();
        for (const install of installs) {
            const group = groups.get(install.template) ?? { installs: 0, workspaces: new Set<number>(), succeeded: 0, failed: 0, last: null };
            group.installs++;
            group.workspaces.add(install.workspace_id);
            const state = typeof install.daemon_job_id === 'string' ? states.get(install.daemon_job_id) : undefined;
            if (state === 'succeeded') group.succeeded++;
            if (state === 'failed' || state === 'timed_out' || state === 'refused') group.failed++;
            const at = stamp(install.created_at);
            if (at !== null && (group.last === null || at > group.last)) group.last = at;
            groups.set(install.template, group);
        }

        const catalog = ServiceTemplateCatalog.make();
        const rows: AppInstallRow[] = [...groups.entries()]
            .sort(([a, x], [b, y]) => y.installs - x.installs || (a < b ? -1 : a > b ? 1 : 0))
            .map(([slug, group]) => {
                const template = catalog.find(slug);
                return {
                    slug,
                    name: template?.name ?? slug,
                    icon: template?.icon ?? null,
                    category: template?.category ?? null,
                    installs: group.installs,
                    workspaces: group.workspaces.size,
                    succeeded: group.succeeded,
                    failed: group.failed,
                    last: group.last,
                };
            });

        const first = await AppInstall.query().min('created_at');

        return {
            total: rows.reduce((sum, row) => sum + row.installs, 0),
            workspaces: new Set(installs.map((i) => i.workspace_id)).size,
            allTime: await AppInstall.query().count(),
            since: first === null || first === undefined ? null : stamp(first),
            rows,
        };
    }
}
