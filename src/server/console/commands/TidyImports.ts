/** app/Console/Commands/TidyImports.php: `imports:tidy`. */
import { Command, type CommandContext } from '@/server/console/Command';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { ReadImport } from '@/server/jobs/ReadImport';
import { Import } from '@/server/models/Import';
import { Imports } from '@/server/support/Imports/Imports';

export const signature = 'imports:tidy';

export const description = 'Fail imports whose read stopped without saying so (dropping what they were read with), and delete imports older than a week';

export async function handle(cmd: CommandContext): Promise<number> {
    // A read whose worker died never says it failed, and would keep its key or export and passphrase.
    // One read again keeps what it read before.
    let stopped = 0;
    const error = __('Reading it took too long. Try again.');
    for (const record of await Import.query().where('status', Import.READING).where('updated_at', '<', now().subMinutes(Imports.READ_MINUTES)).get()) {
        await ReadImport.stop(record, error);
        stopped++;
    }
    // What an import read includes every app's secrets: it isn't kept longer than it takes to move.
    // From when it was last read: reading it again starts the week again.
    const deleted = await Import.query()
        .where((q) =>
            q
                .where('read_at', '<', now().subDays(Imports.KEEP_DAYS))
                .orWhere((inner) => inner.whereNull('read_at').where('created_at', '<', now().subDays(Imports.KEEP_DAYS))),
        )
        .delete();

    cmd.info(`Failed ${stopped} stopped ${stopped === 1 ? 'read' : 'reads'}, deleted ${deleted} old ${deleted === 1 ? 'import' : 'imports'}.`);

    return Command.SUCCESS;
}
