/**
 * App\Support\Machines\MachineIdentity (app/Support/Machines/MachineIdentity.php).
 *
 * Swaps the hardware two machine rows describe, for a move that copied a
 * whole machine onto another: the source's row (its name, apps, deploys,
 * monitors, backups, status page, tags, settings and history) then
 * describes the new hardware, and the destination's row the old one.
 *
 * What a row says about its hardware and the daemon on it goes with the
 * hardware: the daemon's identity (uid and certificate serial, which the
 * gateway's hello looks a row up by), its address and provider, what the
 * daemon reports about itself, the readings it takes and whether it's
 * connected. What a row says about the machine's role stays: its name,
 * environment, settings, what it runs (the services moved with the files,
 * under the same container ids, and a rescan follows), its OS packages
 * (copied too) and its history.
 */
import { transaction } from '@/server/db';
import { Event } from '@/server/events';
import { MachinesSwapped } from '@/server/events/MachinesSwapped';
import { now } from '@/server/laravel/clock';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { DaemonJob } from '@/server/models/DaemonJob';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import { Machine } from '@/server/models/Machine';

/** The part of alert_state about the services: it stays with the row. */
const SERVICE_ALERTS = 'services';

type Alerts = Record<string, unknown>;

export class MachineIdentity {
    static readonly phpClass = 'App\\Support\\Machines\\MachineIdentity';

    /**
     * Columns that describe the hardware and its daemon, swapped. Every
     * other column stays with its row. Column by column:
     *
     *  uid, certificate_serial   the daemon's identity (/etc/serveros, not copied)
     *  ip_address, provider(_manual), region(_manual), tier   where the hardware is
     *  daemon_version, deploy_secrets(_path)   what its daemon is and said it can do
     *  facts                    what the daemon reports about the hardware
     *  disks, disk_percent, memory_used_mb, cpu_percent, load_*, processes,
     *  net_*, telemetry_ts, other_processes   its latest readings
     *  last_seen_at, connected_at, disconnected_at   whether its daemon is connected
     *  reboot_required, restarts   the kernel it booted and what still runs old files
     *
     * Staying: id, workspace_id, name, environment, created_at; the role's
     * settings (machine_policy_id, backup_*, app_settings, service_labels,
     * service_icons, hidden_services, icon_path, log_muted_services,
     * log_ip_masking, log_skip, maintenance_*, protected_services, hosted_by,
     * last_backup_at); what runs there, which moved with the files
     * (inventory, inventory_scanned_at, services_count, service_stats,
     * rescan_wanted_at, proxy, tunnel, traffic, traffic_sites); its OS
     * packages, copied too (updates_*, security_updates_count,
     * held_packages, os_release, vulns_scanned_at). alert_state is split:
     * its services' alerts stay, the hardware's (offline, disk, memory) go.
     */
    static readonly HARDWARE = [
        'uid', 'certificate_serial', 'ip_address', 'provider', 'provider_manual', 'region', 'region_manual', 'tier',
        'daemon_version', 'deploy_secrets', 'deploy_secrets_path', 'facts',
        'disks', 'disk_percent', 'memory_used_mb', 'cpu_percent', 'load_1', 'load_5', 'load_15', 'processes',
        'net_rx_rate', 'net_tx_rate', 'net_rx_bytes', 'net_tx_bytes', 'telemetry_ts', 'other_processes',
        'last_seen_at', 'connected_at', 'disconnected_at', 'reboot_required', 'restarts',
    ] as const;

    /**
     * Swaps the two rows' hardware, in the caller's transaction, with both
     * rows locked. Jobs already sent to either daemon go with it, so its
     * reports find them; jobs held in the panel stay, and go to whichever
     * daemon the row has when they're sent. Both rows send their settings
     * to their daemon again and are scanned again.
     */
    static async swap(a: Machine, b: Machine): Promise<void> {
        await transaction(async () => {
            const rows = await Machine.query().whereKey([a.id, b.id]).orderBy('id').lockForUpdate().get();
            const first = rows.find((m) => m.id === a.id);
            const second = rows.find((m) => m.id === b.id);
            if (first === undefined || second === undefined) return;

            const raw = (m: Machine): Record<string, unknown> => {
                const attributes = m.getAttributes();

                return Object.fromEntries(MachineIdentity.HARDWARE.filter((key) => key in attributes).map((key) => [key, attributes[key]]));
            };
            const [hardwareA, hardwareB] = [raw(first), raw(second)];
            const [alertsA, alertsB] = [(first.alert_state ?? {}) as Alerts, (second.alert_state ?? {}) as Alerts];
            const alerts = (own: Alerts, other: Alerts): string | null => {
                const { [SERVICE_ALERTS]: _theirs, ...merged } = other;
                if (own[SERVICE_ALERTS] !== undefined) merged[SERVICE_ALERTS] = own[SERVICE_ALERTS];

                return Object.keys(merged).length === 0 ? null : JSON.stringify(merged);
            };

            // uid and certificate_serial are unique: one row lets go of them first.
            await Machine.query().whereKey(second.id).update({ uid: null, certificate_serial: null });
            await Machine.query().whereKey(first.id).update({
                ...hardwareB,
                alert_state: alerts(alertsA, alertsB),
                policy_pending: true,
                rescan_wanted_at: now(),
                updated_at: now(),
            });
            await Machine.query().whereKey(second.id).update({
                ...hardwareA,
                alert_state: alerts(alertsB, alertsA),
                policy_pending: true,
                rescan_wanted_at: now(),
                updated_at: now(),
            });

            // A job a daemon has is reported with its uid, which now finds the other row.
            const sent = (m: Machine) => DaemonJob.query().where('machine_id', m.id).whereIn('state', ['queued', 'running']).where('held', false).pluck<string>('id');
            const [jobsA, jobsB] = [await sent(first), await sent(second)];
            await DaemonJob.query().whereKey(jobsA).update({ machine_id: second.id });
            await DaemonJob.query().whereKey(jobsB).update({ machine_id: first.id });

            // The server at a cloud provider, and the join token the daemon came in with, are the hardware's.
            const serverA = await IntegrationServer.query().where('machine_id', first.id).value<number>('id');
            const serverB = await IntegrationServer.query().where('machine_id', second.id).value<number>('id');
            await IntegrationServer.query().whereKey([serverA, serverB].filter((id) => id != null)).update({ machine_id: null });
            if (serverA != null) await IntegrationServer.query().whereKey(serverA).update({ machine_id: second.id });
            if (serverB != null) await IntegrationServer.query().whereKey(serverB).update({ machine_id: first.id });
            const enrolmentsA = await DaemonEnrolment.query().where('machine_id', first.id).pluck<number>('id');
            const enrolmentsB = await DaemonEnrolment.query().where('machine_id', second.id).pluck<number>('id');
            await DaemonEnrolment.query().whereKey(enrolmentsA).update({ machine_id: second.id });
            await DaemonEnrolment.query().whereKey(enrolmentsB).update({ machine_id: first.id });

            await a.refresh();
            await b.refresh();
            // A package's own links to the hardware (a cloud server it runs) follow it here.
            await Event.dispatch(new MachinesSwapped(a, b));
        });
    }
}
