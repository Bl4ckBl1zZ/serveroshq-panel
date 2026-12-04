/** App\Mcp\Tools\Backup\ListBackups (list_backups). */
import { Carbon } from '@/server/laravel/carbon';
import { Rule } from '@/server/laravel/validation';
import { Backup } from '@/server/models/Backup';
import type { Machine } from '@/server/models/Machine';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { BackupView } from './BackupView';

export class ListBackups extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Backup\\ListBackups';

    static readonly DEFAULT_LIMIT = 25;

    static readonly MAX_LIMIT = 100;

    private readonly runner = BackupRunner.make();

    name(): string {
        return 'list_backups';
    }

    title(): string {
        return 'List backups';
    }

    description(): string {
        return (
            'Backups as the dashboard’s Backups page shows them. `backups` is the history, newest first: one entry per service per run, with its id, machine, service (key) and serviceName, trigger (manual, scheduled, workflow, pre-restore: the copy taken just before a restore, which restoring undoes it, or pre-deploy: the app’s data just before a deploy replaced it), state (queued, running, succeeded, failed, or skipped: the service keeps nothing outside its container), size, the destination’s name, where it was stored (location), the error if it failed, startedAt and finishedAt (ISO 8601), seconds taken and the job’s id (get_job follows it), canRestore (cannotRestore says why not: only the newest few per service stay on the machine to restore from) and lastRestore. restore_backup restores one. ' +
            '`machines` (on the first page only) is each machine’s settings: schedule (off, daily or weekly), destination, lastBackupAt, how many services ServerOS can back up, and canBackUpNow, with `unavailable` saying why not (no destination, destination not ready, nothing managed, offline). Only services ServerOS manages (deployed or adopted) are backed up. ' +
            'Filters: machine, service (its key or name), state, trigger, destination (id or name), since and until (ISO 8601). Up to limit entries (default ' +
            ListBackups.DEFAULT_LIMIT +
            ', at most ' +
            ListBackups.MAX_LIMIT +
            '); for older ones pass before = nextCursor. run_backup starts one; update_backup_settings changes the schedule or destination.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            machine: Schema.machine('Only this machine’s backups: its id or name.'),
            service: Schema.string('Only backups of this service: its key (like docker:4f2a…) or its name.', null, 300),
            state: Schema.string('Only backups in this state.', BackupView.STATES),
            trigger: Schema.string('Only backups started this way: manual (Back up now or run_backup), scheduled, or by a workflow.', BackupView.TRIGGERS),
            destination: Schema.string('Only backups sent to this destination: its id or name (list_backup_destinations shows them).', null, 120),
            since: Schema.string('Only backups started at or after this time (ISO 8601, like 2026-05-01 or 2026-05-01T09:00:00Z).', null, 40),
            until: Schema.string('Only backups started at or before this time (ISO 8601). A date alone means the end of that day.', null, 40),
            limit: Schema.integer('How many backups to return (1–' + ListBackups.MAX_LIMIT + ', default ' + ListBackups.DEFAULT_LIMIT + ').', 1, ListBackups.MAX_LIMIT),
            before: Schema.integer('For older backups: the nextCursor from the previous answer.', 1),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            machine: ['nullable', 'max:120', BackupView.reference()],
            service: ['nullable', 'string', 'max:300'],
            state: ['nullable', 'string', Rule.in(BackupView.STATES)],
            trigger: ['nullable', 'string', Rule.in(BackupView.TRIGGERS)],
            destination: ['nullable', 'max:120', BackupView.reference()],
            since: ['nullable', 'string', 'max:40'],
            until: ['nullable', 'string', 'max:40'],
            limit: ['nullable', 'integer', 'min:1', 'max:' + ListBackups.MAX_LIMIT],
            before: ['nullable', 'integer', 'min:1'],
        } as never);
        const isSet = (key: string) => data[key] !== null && data[key] !== undefined;

        const machine = isSet('machine') ? await context.machine(data.machine) : null;
        const destination = isSet('destination') ? await BackupView.findDestination(context, data.destination) : null;
        const since = isSet('since') ? this.time('since', String(data.since), false) : null;
        const until = isSet('until') ? this.time('until', String(data.until), true) : null;
        if (since !== null && until !== null && since.gt(until)) {
            throw new ToolError('since is after until: nothing can match. Swap them?');
        }
        const limit = Math.trunc(Number(data.limit ?? ListBackups.DEFAULT_LIMIT));

        const machines = await context.workspace.machines().with('backupDestination').orderBy('name').get();
        const services = await this.services(context, machine, isSet('service') ? String(data.service).trim() : null);

        const query = Backup.query()
            .whereIn('machine_id', machine !== null ? [machine.id] : machines.map((m) => m.id))
            .with('machine', 'destination');
        if (services !== null) query.where((w) => w.whereIn('service', services.keys).orWhereIn('service_name', services.names));
        if (data.state) query.where('state', data.state);
        if (data.trigger) query.where('trigger', data.trigger);
        if (destination !== null) query.where('backup_destination_id', destination.id);
        if (since !== null) query.where('created_at', '>=', since);
        if (until !== null) query.where('created_at', '<=', until);
        if (data.before) query.where('id', '<', data.before);
        const rows = await query
            .orderByDesc('id')
            .limit(limit + 1)
            .get();

        const page = rows.slice(0, limit);
        const more = rows.length > limit;
        const cannot = await this.runner.cannotRestoreAll(page);

        const answer: Record<string, unknown> = {};
        if (!isSet('before')) {
            const shown: Record<string, unknown>[] = [];
            for (const m of machines) {
                if (machine !== null && m.id !== machine.id) continue;
                shown.push(await BackupView.machine(m as Machine, this.runner, context));
            }
            answer.machines = shown;
        }

        const backups: Record<string, unknown>[] = [];
        for (const b of page) backups.push(await BackupView.backup(b, cannot[b.id] ?? null));

        return {
            ...answer,
            backups,
            count: page.length,
            hasMore: more,
            nextCursor: more ? page[page.length - 1].id : null,
            url: context.url('/backups'),
        };
    }

    private async services(context: McpContext, machine: Machine | null, reference: string | null): Promise<{ keys: string[]; names: string[] } | null> {
        if (reference === null || reference === '') return null;

        const keys = [reference];
        const names = [reference, reference.replace(/^\/+/, '')];
        if (machine !== null) {
            try {
                const service = await context.service(machine, reference);
                keys.push(String(service.key));
                if (typeof service.name === 'string') names.push(service.name);
            } catch (e) {
                if (!(e instanceof ToolError)) throw e;
            }
        }

        return { keys: [...new Set(keys)], names: [...new Set(names)] };
    }

    private time(name: string, value: string, endOfDay: boolean): Carbon {
        let at: Carbon;
        try {
            at = Carbon.parse(value.trim()).utc();
            if (Number.isNaN(at.getTime())) throw new Error('invalid');
        } catch {
            throw new ToolError(`${name} isn’t a time: use ISO 8601, like 2026-05-01 or 2026-05-01T09:00:00Z.`);
        }

        return endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? at.endOfDay() : at;
    }
}
