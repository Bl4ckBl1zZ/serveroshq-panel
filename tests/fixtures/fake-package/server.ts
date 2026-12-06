/**
 * A fake package's server entry (what `src/server/packages.ts` imports for a real one): it uses
 * every one of Laravel's package tools through the Extensions seam. tests/Unit/Extensions/
 * PackageTools.test.ts imports it, as the panel imports the package list.
 */
import type { Kysely } from 'kysely';
import type { LaravelMigration } from '@/server/db/laravelMigrations';
import { onExtensionsBoot } from '@/server/support/Extensions/Extensions';
import de from './lang/de.json';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

/** What the package did, in order (migrations up/down, command runs). */
export const happened: string[] = [];

const createLedgerEntries: LaravelMigration = {
    async up(db: AnyDb) {
        happened.push('up 2026_06_01_000000_create_ledger_entries');
        await db.schema
            .createTable('ledger_entries')
            .addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement())
            .addColumn('workspace_id', 'bigint', (c) => c.notNull())
            .addColumn('amount', 'integer', (c) => c.notNull())
            .addColumn('created_at', 'timestamp')
            .execute();
    },
    async down(db: AnyDb) {
        happened.push('down 2026_06_01_000000_create_ledger_entries');
        await db.schema.dropTable('ledger_entries').execute();
    },
};

const addLedgerSyncedAt: LaravelMigration = {
    async up(db: AnyDb) {
        happened.push('up 2027_06_01_000000_add_ledger_synced_at_to_workspaces');
        await db.schema.alterTable('workspaces').addColumn('ledger_synced_at', 'timestamp').execute();
    },
    async down(db: AnyDb) {
        happened.push('down 2027_06_01_000000_add_ledger_synced_at_to_workspaces');
        await db.schema.alterTable('workspaces').dropColumn('ledger_synced_at').execute();
    },
};

onExtensionsBoot((extensions) => {
    extensions.addMigrations({
        '2026_06_01_000000_create_ledger_entries': createLedgerEntries,
        '2027_06_01_000000_add_ledger_synced_at_to_workspaces': addLedgerSyncedAt,
    });

    extensions.mergeConfig('ledger', { currency: 'EUR', retention_days: 30 });
    extensions.mergeConfig('services', { ledger: { key: 'package-key' }, groq: { key: 'package-groq' } });
    extensions.fillConfig({ 'services.seline.token': 'package-seline-token', 'mail.support.address': 'help@ledger.test' });

    extensions.addCommands([
        {
            signature: 'ledger:sync {--dry : Only say what would change}',
            description: 'Sync the ledger',
            handle: async (cmd) => {
                happened.push(`ledger:sync${cmd.option('dry') === true ? ' --dry' : ''}`);
                cmd.info(cmd.option('dry') === true ? 'Would sync 0 entries.' : 'Synced 0 entries.');
                return 0;
            },
        },
        // The panel has admin:grant: its own command wins.
        { signature: 'admin:grant', description: 'Not the panel’s', handle: async () => 7 },
    ]);

    extensions.addSchedule((schedule) => {
        schedule.command('ledger:sync').everyFiveMinutes().withoutOverlapping(10);
    });

    extensions.addJsonTranslations({ de });

    extensions.addModelCasts('App\\Models\\Machine', { maintenance_reason: 'array' });
});
