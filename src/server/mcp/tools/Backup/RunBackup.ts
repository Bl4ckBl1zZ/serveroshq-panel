/** App\Mcp\Tools\Backup\RunBackup (run_backup). */
import { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { BackupView } from './BackupView';

export class RunBackup extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Backup\\RunBackup';

    private readonly runner = BackupRunner.make();

    private readonly queue = DaemonJobQueue.make();

    name(): string {
        return 'run_backup';
    }

    title(): string {
        return 'Back up now';
    }

    description(): string {
        return (
            'Backs up a machine now, as the Backups page’s “Back up now” does: every service ServerOS manages on it (deployed or adopted; others aren’t backed up) is copied to the machine’s backup destination, one job per service. Needs a destination that is ready (update_backup_settings sets one) and the machine online; otherwise it says why and starts nothing. ' +
            'Pass machine "' +
            WorkflowSteps.ALL_MACHINES +
            '" to back up every machine in the workspace, as a workflow’s “Back up every machine” step does: machines that are offline or not set up are skipped and listed with the reason. That starts work on every machine at once, so tell the person first. ' +
            'Returns the backups started (ids, services, states) and their jobs. Backups can take minutes to hours: pass wait (up to 25 seconds) for small ones, then follow with list_backups (state, size, error) or get_job.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                machine: Schema.machine('The machine to back up: its id or name, or "' + WorkflowSteps.ALL_MACHINES + '" for every machine that can be.'),
                wait: Schema.integer('Seconds to wait for the backups to finish before answering (0–25, default 0). They keep running either way.', 0, McpContext.MAX_WAIT_SECONDS),
            },
            ['machine'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            machine: ['required', 'max:120', BackupView.reference()],
            wait: ['sometimes', 'integer', 'min:0', 'max:' + McpContext.MAX_WAIT_SECONDS],
        } as never);
        const wait = Math.trunc(Number(data.wait ?? 0));

        if (String(data.machine).trim() === WorkflowSteps.ALL_MACHINES) {
            return this.everything(context, wait);
        }

        const machine = await context.machine(data.machine);
        const from = Math.trunc(Number((await Backup.query().where('machine_id', machine.id).max('id')) ?? 0));

        let started: number;
        try {
            started = await this.runner.run(machine, context.user, 'manual');
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            throw new ToolError(`Couldn’t back up ${machine.name}: ${e.message}`);
        }
        await context.record('backup.run', machine.name, machine, { services: started });

        // Only the ones this call started, not scheduled or workflow backups made at the same time.
        const backups = await this.settle(await Backup.query().where('machine_id', machine.id).where('id', '>', from).where('trigger', 'manual').get(), wait);

        return {
            machine: { id: machine.id, name: machine.name },
            started,
            ...backups,
            note: started === 0 ? 'No backup could be sent to the machine; see each one’s error.' : null,
            url: context.url('/backups'),
        };
    }

    private async everything(context: McpContext, wait: number): Promise<Record<string, unknown>> {
        const machines = await context.workspace.machines().with('backupDestination').orderBy('name').get();
        if (machines.length === 0) throw new ToolError('Connect a machine first.');

        const from = Math.trunc(
            Number(
                (await Backup.query()
                    .whereIn(
                        'machine_id',
                        machines.map((m) => m.id),
                    )
                    .max('id')) ?? 0,
            ),
        );
        const done: { id: number; name: string; services: number }[] = [];
        const skipped: { id: number; name: string; reason: string }[] = [];
        let services = 0;

        for (const machine of machines) {
            const reason = await this.queue.unavailable(machine);
            if (reason !== null) {
                skipped.push({ id: machine.id, name: machine.name, reason });
                continue;
            }
            let started: number;
            try {
                started = await this.runner.run(machine, context.user, 'manual');
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                skipped.push({ id: machine.id, name: machine.name, reason: e.message });
                continue;
            }
            await context.record('backup.run', machine.name, machine, { services: started });
            done.push({ id: machine.id, name: machine.name, services: started });
            services += started;
        }

        if (done.length === 0) {
            throw new ToolError('No machine could be backed up. ' + skipped.map((s) => `${s.name}: ${s.reason}`).join(' '));
        }

        const backups = await this.settle(
            await Backup.query()
                .whereIn(
                    'machine_id',
                    done.map((d) => d.id),
                )
                .where('id', '>', from)
                .where('trigger', 'manual')
                .get(),
            wait,
        );

        return {
            machines: done,
            skipped,
            started: services,
            ...backups,
            url: context.url('/backups'),
        };
    }

    private async settle(backups: Backup[], wait: number): Promise<{ backups: Record<string, unknown>[]; jobs: Record<string, unknown>[]; finished: boolean }> {
        const ids = backups.map((b) => b.daemon_job_id).filter((id): id is string => id !== null && id !== '' && id !== '0');
        const load = () => DaemonJob.query().whereIn('id', ids).orderBy('created_at').get();
        let jobs = await load();

        const deadline = Date.now() + Math.max(0, Math.min(McpContext.MAX_WAIT_SECONDS, wait)) * 1000;
        while (jobs.some((job) => !McpContext.FINISHED.includes(job.state)) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            jobs = await load();
        }

        const fresh = await Backup.query()
            .whereKey(backups.map((b) => b.id))
            .with('machine', 'destination')
            .orderBy('id')
            .get();
        const rows: Record<string, unknown>[] = [];
        for (const b of fresh) rows.push(await BackupView.backup(b));
        const presented: Record<string, unknown>[] = [];
        for (const job of jobs) presented.push(await Present.job(job, 10));

        return {
            backups: rows,
            jobs: presented,
            finished: fresh.every((b) => b.state !== 'queued' && b.state !== 'running'),
        };
    }
}
