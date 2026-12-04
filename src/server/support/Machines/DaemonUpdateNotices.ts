/**
 * App\Support\Machines\DaemonUpdateNotices (app/Support/Machines/DaemonUpdateNotices.php):
 * telling a workspace a daemon release waits for its approval, and noting a daemon that
 * updated itself.
 */
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import type { DaemonRelease } from '@/server/models/DaemonRelease';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';

export class DaemonUpdateNotices {
    static readonly phpClass = 'App\\Support\\Machines\\DaemonUpdateNotices';

    constructor(private readonly alerts: MonitorAlerts = MonitorAlerts.make()) {}

    async waiting(workspace: Workspace, release: DaemonRelease, machines: Machine[]): Promise<void> {
        if (machines.length === 0) {
            return;
        }
        const count = machines.length;
        const names = machines.slice(0, 5).map((m) => m.name).join(', ') + (count > 5 ? ' ' + __('and :count more', { count: count - 5 }) : '');
        await Activity.system(workspace.id, 'daemon.update_waiting', release.version, null, { machines: count });

        const lines = [
            count === 1 ? `${names} waits for you to approve it: its policy asks first.` : `${count} machines wait for you to approve it, because their policy asks first: ${names}.`,
            'Open a machine’s settings to see what’s in it and install it, or install it on every machine a policy covers from Settings › Machine policies.',
        ];
        if (release.notes_url != null) {
            lines.push(`What’s in it: ${release.notes_url}`);
        }
        await this.alerts.notify(
            workspace,
            'daemon.update_waiting',
            `Daemon ${release.version} is ready to install`,
            lines,
            workspace.url('/settings/machine-policies'),
            false,
            'Review the update',
            { release: { version: release.version, notes: release.notes_url ?? null }, machines: count },
        );
    }

    async updated(machine: Machine, from: string, to: string): Promise<void> {
        if (!DaemonUpdates.newer(to, from)) {
            return;
        }
        await Activity.system(machine.workspace_id, 'machine.daemon_updated', machine.name, machine, { from, to });
    }
}
