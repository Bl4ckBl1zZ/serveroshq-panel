/** app/Console/Commands/TidyImports.php: `imports:tidy`. */
import { Command, type CommandContext } from '@/server/console/Command';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { ReadImport } from '@/server/jobs/ReadImport';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Import } from '@/server/models/Import';
import { ImportItem } from '@/server/models/ImportItem';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { Builder } from '@/server/orm/Builder';
import { DokployData } from '@/server/support/Imports/Dokploy/DokployData';
import { Imports } from '@/server/support/Imports/Imports';

export const signature = 'imports:tidy';

export const description = 'Fail imports whose read stopped without saying so (dropping what they were read with), and delete imports older than a week that nothing has moved from';

export async function handle(cmd: CommandContext): Promise<number> {
    // A read whose worker died never says it failed, and would keep its key or export and passphrase.
    // One read again keeps what it read before.
    let stopped = 0;
    const error = __('Reading it took too long. Try again.');
    for (const record of await Import.query().where('status', Import.READING).where('updated_at', '<', now().subMinutes(Imports.READ_MINUTES)).get()) {
        await ReadImport.stop(record, error);
        stopped++;
    }
    const settled = (await settleStuck()) + (await DokployData.make().settleStuck());
    // What an import read includes every app's secrets: it isn't kept longer than it takes to move. One a service has
    // moved from, or is still moving from, stays, as what ties the moved apps to where they came from, but what it read
    // goes after a month.
    // Both from when it was last read: reading it again starts them again.
    const deleted = await Import.query()
        .where((q) => readBefore(q, Imports.KEEP_DAYS))
        .whereDoesntHave('items', (q) => q.whereNotNull('service').whereIn('state', [ImportItem.DEPLOYING, ImportItem.DONE]))
        .delete();
    await Import.query()
        .where((q) => readBefore(q, Imports.KEEP_MOVED_DAYS))
        .whereNotNull('snapshot')
        .update({ snapshot: null, updated_at: now() });

    cmd.info(
        `Failed ${stopped} stopped ${stopped === 1 ? 'read' : 'reads'}, settled ${settled} stuck ${settled === 1 ? 'move' : 'moves'}, deleted ${deleted} old ${deleted === 1 ? 'import' : 'imports'}.`,
    );

    return Command.SUCCESS;
}

/** Imports last read (or, never read, made) more than so many days ago. */
function readBefore<Q extends Builder<Import>>(query: Q, days: number): Q {
    return query.where('read_at', '<', now().subDays(days)).orWhere((q) => q.whereNull('read_at').where('created_at', '<', now().subDays(days)));
}

/**
 * Services said to be moving whose deploy is over without word reaching them (the panel stopped
 * waiting, or the machine never answered), or never went out (the worker stopped first): settled
 * from their job, so they don't stay moving for ever. A deploy the panel stopped waiting for may
 * still run on the machine, so it's left until its time is up. One whose worker stopped after its
 * deploy went out but before it was noted is found by its service, and settled from that.
 */
async function settleStuck(): Promise<number> {
    let settled = 0;
    const items = (await ImportItem.query()
        .where('state', ImportItem.DEPLOYING)
        .where('updated_at', '<', now().subMinutes(Imports.READ_MINUTES))
        .with('job', 'node', 'import')
        .get()) as ImportItem[];
    for (const item of items) {
        const job = (await item.related<DaemonJob | null>('job')) ?? (await unnoted(item));
        if (job !== null && ((job.isActive() && !job.isStale()) || Imports.justCancelled(job))) {
            continue;
        }
        if (job !== null) {
            // As if its word had come: done, or failed and taken off the machine.
            await Imports.jobFinished(job);
        }
        const fresh = await item.fresh();
        // Unless a later deploy of the service carries it on (a retry from its job page): that deploy's word settles it.
        if (fresh?.state === ImportItem.DEPLOYING && (job === null || fresh.daemon_job_id === job.id)) {
            await (await item.related<ProjectNode | null>('node'))?.delete();
            await item.forceFill({ state: ImportItem.FAILED, project_node_id: null, error: __('Its deploy didn’t start. Move it again.') }).save();
        }
        settled++;
    }

    return settled;
}

/**
 * The deploy that went out for an item whose worker stopped before noting it: its service's, on
 * its machine, sent by this import's move, since the item last changed. Someone's own deploy of a
 * service with that name isn't it: a failed one would be taken off with its data. Noted now, so its
 * word settles the item like any other.
 */
async function unnoted(item: ImportItem): Promise<DaemonJob | null> {
    const node = await item.related<ProjectNode | null>('node');
    const machine = node?.machine_id ?? (await item.related<Import | null>('import'))?.machine_id ?? null;
    if (item.service === null || machine === null || item.updated_at === null) {
        return null;
    }
    const job = (await DaemonJob.query()
        .where('machine_id', machine)
        .where('kind', 'deploy')
        .where('service', item.service)
        .where('trigger', Imports.trigger(item.import_id))
        .where('created_at', '>=', item.updated_at)
        .whereNotIn('id', ImportItem.query().whereNotNull('daemon_job_id').select('daemon_job_id'))
        .oldest()
        .first()) as DaemonJob | null;
    if (job !== null) {
        await item.forceFill({ daemon_job_id: job.id }).save();
    }

    return job;
}
