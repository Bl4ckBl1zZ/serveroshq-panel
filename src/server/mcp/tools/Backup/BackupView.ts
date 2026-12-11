/** App\Mcp\Tools\Backup\BackupView: how the backup tools show backups, machines and destinations, and finding a destination. */
import { sql } from 'kysely';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import type { Backup } from '@/server/models/Backup';
import type { BackupDestination } from '@/server/models/BackupDestination';
import type { Machine } from '@/server/models/Machine';
import { BackupDestinations } from '@/server/support/Backups/BackupDestinations';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { ToolError } from '../../ToolError';

type Fail = (message: string) => void;

const LABELS: Record<string, string> = {
    queued: 'Queued',
    running: 'Running',
    succeeded: 'Done',
    failed: 'Failed',
    skipped: 'Nothing to keep',
};

const ucfirst = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

export const BackupView = {
    phpClass: 'App\\Mcp\\Tools\\Backup\\BackupView',

    STATES: ['queued', 'running', 'succeeded', 'failed', 'skipped'],

    TRIGGERS: ['manual', 'scheduled', 'workflow', 'pre-restore', 'pre-deploy'],

    async backup(backup: Backup, cannotRestore: string | null = null): Promise<Record<string, unknown>> {
        const finished = backup.finished_at;
        const machine = await backup.related<Machine>('machine');
        const destination = await backup.related<BackupDestination | null>('destination');

        return {
            id: backup.id,
            machine: { id: backup.machine_id, name: machine.name },
            service: backup.service,
            serviceName: backup.service_name,
            trigger: backup.trigger,
            state: backup.state,
            status: LABELS[backup.state] ?? ucfirst(backup.state),
            bytes: backup.bytes,
            size: backup.bytes !== null ? WorkspaceHealth.bytes(backup.bytes) : null,
            destination: destination === null ? null : { id: destination.id, name: destination.name },
            location: backup.location,
            error: backup.error,
            startedAt: backup.created_at?.toIso8601String() ?? null,
            finishedAt: finished?.toIso8601String() ?? null,
            seconds: finished !== null && backup.created_at !== null ? Math.trunc(Math.max(0, backup.created_at.diffInSeconds(finished))) : null,
            jobId: backup.daemon_job_id,
            canRestore: cannotRestore === null && backup.state === 'succeeded' && backup.snapshot !== null,
            cannotRestore,
            lastRestore:
                backup.restore_state === null
                    ? null
                    : {
                          state: backup.restore_state,
                          error: backup.restore_error,
                          at: backup.restored_at?.toIso8601String() ?? null,
                          jobId: backup.restore_job_id,
                      },
        };
    },

    async machine(machine: Machine, runner: BackupRunner, context: McpContext): Promise<Record<string, unknown>> {
        const destination = await machine.related<BackupDestination | null>('backupDestination');
        const reason = await runner.unavailable(machine);

        return {
            id: machine.id,
            name: machine.name,
            status: Present.connection(machine),
            schedule: machine.backup_schedule ?? 'off',
            keep: BackupRunner.keeps(machine),
            canChooseKeep: DaemonJobQueue.canChooseBackupKeep(machine),
            cannotKeepFewer: DaemonJobQueue.canChooseBackupKeep(machine) ? await BackupRunner.cannotKeepFewer(machine) : null,
            destination: destination === null ? null : { id: destination.id, name: destination.name, type: destination.type, status: destination.status },
            lastBackupAt: machine.last_backup_at?.toIso8601String() ?? null,
            backupableServices: machine.backupableServices().length,
            canBackUpNow: reason === null,
            unavailable: reason,
            url: context.url('/backups'),
        };
    },

    async destination(destination: BackupDestination, machines: Machine[], last: Backup | null = null): Promise<Record<string, unknown>> {
        const using = machines.filter((m) => m.backup_destination_id === destination.id).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        const receiver = destination.type === 'machine' ? (machines.find((m) => m.id === destination.machine_id) ?? null) : null;

        return {
            id: destination.id,
            name: destination.name,
            type: destination.type,
            kind: destination.type === 's3' ? 'S3-compatible bucket' : 'Another machine (SFTP)',
            where: await destination.describe(),
            accessKey: destination.type === 's3' ? BackupDestinations.maskKey(String((destination.settings as Record<string, unknown> | null)?.access_key ?? '')) : null,
            receivingMachine: receiver === null ? null : { id: receiver.id, name: receiver.name },
            status: destination.status,
            statusMessage: destination.status_message,
            machines: using.map((m) => ({ id: m.id, name: m.name, schedule: m.backup_schedule ?? 'off' })),
            machineCount: using.length,
            lastBackup:
                last === null
                    ? null
                    : {
                          id: last.id,
                          machine: (await last.related<Machine>('machine')).name,
                          serviceName: last.service_name,
                          state: last.state,
                          at: (last.finished_at ?? last.created_at)?.toIso8601String() ?? null,
                      },
            createdAt: destination.created_at?.toIso8601String() ?? null,
        };
    },

    async findDestination(context: McpContext, reference: unknown): Promise<BackupDestination> {
        const ref = String(reference ?? '').trim();
        const query = () => context.workspace.backupDestinations();

        if (/^\d+$/.test(ref)) {
            const found = await query().find(Number(ref));
            if (found !== null) return found;
        }

        const matches = await query()
            .whereRaw(sql`lower(name) = ${ref.toLowerCase()}`)
            .get();
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
            throw new ToolError(`Several backup destinations are called “${ref}”: ` + matches.map((d) => `#${d.id}`).join(', ') + '. Use the id.');
        }

        const names = (await query().orderBy('name').limit(10).pluck('name')) as string[];

        throw new ToolError(
            `No backup destination “${ref}” in ${context.workspace.name}.` +
                (names.length > 0 ? ' There are: ' + names.join(', ') + '.' : ' There are none yet: add one with add_backup_destination or on the Backups page (' + context.url('/backups') + ').'),
        );
    },

    async throttle(context: McpContext, action: string, message: string, perMinute = 20): Promise<void> {
        const key = `mcp-backup-destinations:${action}:${context.workspace.id}:${context.user.id}`;
        if (await RateLimiter.tooManyAttempts(key, perMinute)) {
            throw new ToolError(message + ' Try again in ' + (await RateLimiter.availableIn(key)) + ' s.');
        }
        await RateLimiter.hit(key, 60);
    },

    reference(): (attribute: string, value: unknown, fail: Fail) => void {
        return (attribute, value, fail) => {
            const isInt = typeof value === 'number' && Number.isInteger(value);
            if (!(typeof value === 'string' && value.trim() !== '') && !isInt) {
                fail(`The ${attribute} must be an id or a name.`);
            }
        };
    },
};
