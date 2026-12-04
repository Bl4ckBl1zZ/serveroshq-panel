/**
 * App\Support\Health\WeeklySummary (app/Support/Health/WeeklySummary.php): a workspace's
 * week in a few lines (uptime, deploys and backups, what needs attention), for the weekly
 * summary mail. Null for a workspace with no machines and no monitors.
 */
import { now } from '@/server/laravel/clock';
import { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import { MonitorIncident } from '@/server/models/MonitorIncident';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';
import { WorkspaceHealth } from './WorkspaceHealth';

export interface Summary {
    headline: string;
    sections: { title: string; lines: string[] }[];
}

/** rtrim(rtrim(number_format($n, 2), '0'), '.'). */
function percent(n: number): string {
    const fixed = ((Math.sign(n) * Math.round(Math.abs(n) * 100)) / 100).toFixed(2);
    return fixed.replace(/0+$/, '').replace(/\.$/, '');
}

function count(n: number, noun: string): string {
    return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

export class WeeklySummary {
    constructor(private readonly health: WorkspaceHealth = new WorkspaceHealth()) {}

    async build(workspace: Workspace): Promise<Summary | null> {
        const machines = await workspace.machines().get();
        const monitors = await workspace.monitors().where('paused', false).orderBy('name').get();
        if (machines.length === 0 && monitors.length === 0) return null;
        const since = now().subDays(7);
        const sections: Summary['sections'] = [];
        const machineIds = machines.map((m) => m.id);
        const monitorIds = monitors.map((m) => m.id);

        if (monitors.length > 0) {
            const incidents = await MonitorIncident.query().whereIn('monitor_id', monitorIds).where('started_at', '>=', since).get();
            const lines = monitors.map((monitor) => {
                const uptime = monitor.uptime(7);
                const down = incidents.filter((i) => i.monitor_id === monitor.id);
                const seconds = Math.trunc(down.reduce((sum, i) => sum + i.started_at.diffInSeconds(i.resolved_at ?? now()), 0));

                return `${monitor.name}: ${uptime === null ? 'no checks' : `${percent(uptime)}% up`}`
                    + (down.length > 0 ? `, down ${down.length} ${down.length === 1 ? 'time' : 'times'} for ${MonitorAlerts.duration(seconds)}` : '');
            });
            sections.push({ title: 'Uptime', lines });
        }

        const deploys = await DaemonJob.query().whereIn('machine_id', machineIds).where('kind', 'deploy').where('created_at', '>=', since).select('state', 'service').get();
        const backups = await Backup.query().whereIn('machine_id', machineIds).where('created_at', '>=', since).select('state').get();
        const workflowIds = (await workspace.workflows().pluck('id')) as number[];
        const runs = await WorkflowRun.query().whereIn('workflow_id', workflowIds).where('started_at', '>=', since).select('state').get();
        const failed = (rows: { state: string }[]) => rows.filter((row) => row.state === 'failed').length;
        const services = [...new Set(deploys.map((d) => d.service).filter((s): s is string => s !== null && s !== '' && s !== '0'))].slice(0, 4);
        const work = [
            deploys.length === 0
                ? null
                : count(deploys.filter((d) => d.state === 'succeeded').length, 'deploy') + (failed(deploys) ? `, ${failed(deploys)} failed` : '') + ` (${services.join(', ')})`,
            backups.length === 0 ? 'No backups ran.' : count(backups.filter((b) => b.state === 'succeeded').length, 'backup') + (failed(backups) ? `, ${failed(backups)} failed` : ''),
            runs.length === 0 ? null : count(runs.length, 'workflow run') + (failed(runs) ? `, ${failed(runs)} failed` : ''),
        ].filter((line): line is string => line !== null);
        sections.push({ title: 'This week', lines: work });

        const issues = (await this.health.issues(workspace, machines)).filter((i) => i.severity !== WorkspaceHealth.NOTICE);
        sections.push({
            title: 'Needs attention',
            lines: issues.length === 0 ? ['Nothing right now.'] : issues.slice(0, 6).map((i) => i.title),
        });

        const downtime = monitors.length === 0 ? null : await MonitorIncident.query().whereIn('monitor_id', monitorIds).where('started_at', '>=', since).count();
        const headline =
            issues.length > 0
                ? `${issues.length} ${issues.length === 1 ? 'thing needs' : 'things need'} attention`
                : downtime === null
                  ? 'Everything is running'
                  : downtime > 0
                    ? `${count(downtime, 'outage')} this week`
                    : 'No downtime this week';

        return { headline, sections };
    }
}
