/**
 * Laravel's package tools through the extensions seam (docs/extensions.md, "Migrations,
 * config, commands, schedule, strings"): a fake package (tests/fixtures/fake-package) registers
 * migrations, config, a command, a schedule entry, translations and model casts on the Extensions
 * boot, as a real one does from src/server/packages.ts, and the panel's migrate, config(),
 * Artisan, scheduler, translator and models pick them up.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql, type Kysely } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { happened } from '@tests/fixtures/fake-package/server';
import { MachineFactory } from '@tests/factories';
import { Artisan, artisan, findCommand } from '@/server/console/kernel';
import { EventMutex, runEvent, Schedule, ScheduleRunner, buildSchedule } from '@/server/console/schedule';
import { db } from '@/server/db';
import { run as runMigrateCli } from '@/server/db/cli';
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { config, resetConfig, setConfig } from '@/server/laravel/config';
import { __, has, withLocale } from '@/server/laravel/translator';
import { Machine } from '@/server/models/Machine';
import { extensions } from '@/server/support/Extensions/Extensions';
import { clearPackages, registerPackage } from '@/ui/packageRegistry';
import { loadLanguage } from '@/ui/lib/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const raw = () => db() as unknown as Kysely<any>;
const EXTENSIONS = 'App\\Support\\Extensions\\Extensions';

afterEach(() => {
    happened.length = 0;
    clearPackages();
});

async function tables(): Promise<string[]> {
    return (await sql<{ name: string }>`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`.execute(raw())).rows.map((r) => r.name);
}

async function columns(table: string): Promise<string[]> {
    return (await sql<{ name: string }>`select name from pragma_table_info(${table}) order by name`.execute(raw())).rows.map((r) => r.name);
}

const migrationRows = async () =>
    (await raw().selectFrom('migrations').select(['migration', 'batch']).where('migration', 'in', ['2026_06_01_000000_create_ledger_entries', '2027_01_01_000000_create_tags', '2027_06_01_000000_add_ledger_synced_at_to_workspaces']).orderBy('migration').execute()).map(
        (r) => [String(r.migration), Number(r.batch)],
    );

describe('migrations', () => {
    it('run with the panel’s in name order as one batch, and roll back with their down()', async () => {
        extensions();
        // Take the panel's tags migration back, so it is pending next to the package's two.
        await artisan('migrate:rollback', { '--step': 1 }).expectsOutputToContain('2027_01_01_000000_create_tags').assertSuccessful();
        const withoutTags = await tables();

        const { output } = await artisan('migrate').assertSuccessful();
        const order = [...output.matchAll(/(\d{4}_\d{2}_\d{2}_\d{6}_\w+) \.+ DONE/g)].map((m) => m[1]);
        expect(order).toEqual(['2026_06_01_000000_create_ledger_entries', '2027_01_01_000000_create_tags', '2027_06_01_000000_add_ledger_synced_at_to_workspaces']);
        expect(happened).toEqual(['up 2026_06_01_000000_create_ledger_entries', 'up 2027_06_01_000000_add_ledger_synced_at_to_workspaces']);
        expect(await migrationRows()).toEqual([
            ['2026_06_01_000000_create_ledger_entries', 2],
            ['2027_01_01_000000_create_tags', 2],
            ['2027_06_01_000000_add_ledger_synced_at_to_workspaces', 2],
        ]);
        expect(await tables()).toContain('ledger_entries');
        expect(await columns('workspaces')).toContain('ledger_synced_at');
        await artisan('migrate:status').expectsOutputToContain('2026_06_01_000000_create_ledger_entries').assertSuccessful();
        await artisan('migrate').expectsOutputToContain('Nothing to migrate.').assertSuccessful();

        // Without --step: the last batch, newest first.
        happened.length = 0;
        await artisan('migrate:rollback').expectsOutputToContain('Rolling back migrations.').assertSuccessful();
        expect(happened).toEqual(['down 2027_06_01_000000_add_ledger_synced_at_to_workspaces', 'down 2026_06_01_000000_create_ledger_entries']);
        expect(await tables()).toEqual(withoutTags);
        expect(await columns('workspaces')).not.toContain('ledger_synced_at');
        expect(await migrationRows()).toEqual([]);
    });

    it('skip one that already ran under Laravel', async () => {
        extensions();
        await raw().insertInto('migrations').values({ migration: '2026_06_01_000000_create_ledger_entries', batch: 1 }).execute();
        await artisan('migrate').assertSuccessful();
        expect(happened).toEqual(['up 2027_06_01_000000_add_ledger_synced_at_to_workspaces']);
        await artisan('migrate:rollback').assertSuccessful();
        expect(happened.at(-1)).toBe('down 2027_06_01_000000_add_ledger_synced_at_to_workspaces');
    });

    it('run from npm run migrate (db/cli.ts) on a new database, and roll back there', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'package-migrate-'));
        const saved = { connection: process.env.DB_CONNECTION, database: process.env.DB_DATABASE, url: process.env.DB_URL };
        process.env.DB_CONNECTION = 'sqlite';
        process.env.DB_DATABASE = path.join(dir, 'database.sqlite');
        delete process.env.DB_URL;
        try {
            const lines: string[] = [];
            expect(await runMigrateCli(['migrate'], (l) => lines.push(l))).toBe(0);
            expect(lines).toEqual([
                'Migrated  2027_01_01_000001_baseline',
                'Migrated  2026_06_01_000000_create_ledger_entries',
                'Migrated  2027_01_02_000000_add_auth_mount_to_openbao_integrations',
                'Migrated  2027_01_02_000100_index_app_remotes_job_id',
                'Migrated  2027_01_02_000200_add_restarts_to_machines',
                'Migrated  2027_01_03_000000_create_external_services',
                'Migrated  2027_01_03_000100_add_logins_to_external_services',
                'Migrated  2027_01_04_000000_create_railway_services',
                'Migrated  2027_01_05_000000_move_service_groups_to_workspaces',
                'Migrated  2027_01_06_000000_add_host_control_to_workflows',
                'Migrated  2027_01_06_000100_add_other_processes_to_machines',
                'Migrated  2027_01_06_001000_create_sso_tables',
                'Migrated  2027_01_06_001100_complete_sso',
                'Migrated  2027_01_06_001200_clear_unsafe_sso_urls',
                'Migrated  2027_01_06_001300_give_sso_connections_their_own_redirect_uri',
                'Migrated  2027_01_06_001400_add_sessions_ended_at_to_users',
                'Migrated  2027_01_06_001500_add_ceiling_to_workspace_sso_connections',
                'Migrated  2027_01_06_001600_add_proved_trust_to_workspace_sso_connections',
                'Migrated  2027_01_06_002000_create_scim_provisioning',
                'Migrated  2027_01_06_002100_add_ceiling_to_workspace_scim_tokens',
                'Migrated  2027_01_06_003000_add_agent_access_to_workflows',
                'Migrated  2027_01_06_011000_create_app_load_balancers',
                'Migrated  2027_01_06_011100_create_app_elastic_nodes',
                'Migrated  2027_01_07_000000_add_backup_keep_to_machines',
                'Migrated  2027_01_07_000000_create_netbird_tables',
                'Migrated  2027_01_07_000100_add_backup_kept_from_to_machines',
                'Migrated  2027_01_07_000100_add_deploy_secrets_to_machines',
                'Migrated  2027_01_07_000200_add_deploy_secrets_path_to_machines',
                'Migrated  2027_01_07_000200_add_keep_to_backups',
                'Migrated  2027_01_07_000300_add_failed_after_snapshot_to_backups',
                'Migrated  2027_01_07_001100_add_update_restarts_and_protected_services',
                'Migrated  2027_01_07_004950_create_import_items_table',
                'Migrated  2027_01_07_005100_add_data_to_import_items',
                'Migrated  2027_01_08_000000_add_offsite_to_install_identity',
                'Migrated  2027_01_09_000000_add_acknowledged_at_to_daemon_jobs',
                'Migrated  2027_01_10_000000_add_run_at_to_panel_updates',
                'Migrated  2027_01_11_000000_add_appearance_to_users_table',
                'Migrated  2027_01_11_000001_add_lookup_indexes',
                'Migrated  2027_01_11_000002_add_log_count_hours',
                'Migrated  2027_01_12_000000_add_marketing_emails_at_to_users_table',
        'Migrated  2027_01_13_000000_add_docker_cleanup_to_machine_policies',
                'Migrated  2027_01_14_000000_add_dashboard_performance_indexes',
                'Migrated  2027_01_15_000000_add_blur_ips_to_users_table',
                'Migrated  2027_01_16_000000_widen_legacy_tag_names',
                'Migrated  2027_01_17_000000_create_machine_moves_tables',
                'Migrated  2027_01_18_000000_add_dashboard_design_to_users_table',
                'Migrated  2027_06_01_000000_add_ledger_synced_at_to_workspaces',
            ]);

            lines.length = 0;
            expect(await runMigrateCli(['migrate:rollback'], (l) => lines.push(l))).toBe(0);
            expect(lines).toEqual(['Rolled back  2027_06_01_000000_add_ledger_synced_at_to_workspaces', 'Rolled back  2026_06_01_000000_create_ledger_entries']);

            lines.length = 0;
            expect(await runMigrateCli(['migrate:status'], (l) => lines.push(l))).toBe(0);
            expect(lines).toContain('Pending  2026_06_01_000000_create_ledger_entries');
            expect(lines).toContain('Pending  2027_06_01_000000_add_ledger_synced_at_to_workspaces');
        } finally {
            for (const [key, value] of Object.entries({ DB_CONNECTION: saved.connection, DB_DATABASE: saved.database, DB_URL: saved.url })) {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            }
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('need a migration’s name and both directions', () => {
        expect(() => extensions().addMigrations({ create_things: { up: async () => {}, down: async () => {} } })).toThrow(/YYYY_MM_DD_HHMMSS/);
        // @ts-expect-error a migration without down()
        expect(() => extensions().addMigrations({ '2027_07_01_000000_create_things': { up: async () => {} } })).toThrow(/up\(\) and a down\(\)/);
    });
});

describe('config', () => {
    it('merges a package’s config under the panel’s and fills what the environment left empty', () => {
        setConfig({ 'services.seline.token': null });
        extensions();
        expect(config('ledger')).toEqual({ currency: 'EUR', retention_days: 30 });
        expect(config('services.ledger.key')).toBe('package-key');
        // The panel's own `services.groq` wins over the package's.
        expect(config('services.groq.key')).not.toBe('package-groq');
        expect(config('services.seline.token')).toBe('package-seline-token');

        setConfig({ 'services.seline.token': 'set-by-env' });
        extensions().fillConfig({ 'services.seline.token': 'package-seline-token' });
        expect(config('services.seline.token')).toBe('set-by-env');
    });

    it('applies whether the config was read before the packages booted or after, and again after a reset', () => {
        // Read first, then boot. Without a package, a blank support address is the from address;
        // a package's fill still counts it as empty, as its register() ran before the panel's.
        resetConfig();
        app.forgetInstance(EXTENSIONS);
        expect(config('ledger')).toBeUndefined();
        expect(config('mail.support.address')).toBe(config('mail.from.address'));
        extensions();
        expect(config('ledger.currency')).toBe('EUR');
        expect(config('mail.support.address')).toBe('help@ledger.test');

        // Boot first, then read.
        resetConfig();
        app.forgetInstance(EXTENSIONS);
        extensions();
        expect(config('ledger.currency')).toBe('EUR');
        expect(config('mail.support.address')).toBe('help@ledger.test');

        // An address the environment set is kept.
        setConfig({ 'mail.support.address': 'support@panel.test' });
        extensions().applyConfig();
        expect(config('mail.support.address')).toBe('support@panel.test');

        // config() built anew (as tests and config:clear do) keeps the package's.
        resetConfig();
        expect(config('ledger.retention_days')).toBe(30);
    });
});

describe('commands', () => {
    it('runs a package’s command, lists it, and keeps the panel’s command of the same name', async () => {
        extensions();
        await artisan('ledger:sync --dry').expectsOutputToContain('Would sync 0 entries.').assertSuccessful();
        expect(happened).toEqual(['ledger:sync --dry']);
        expect(Artisan.all()).toContain('ledger:sync');
        await artisan('list').expectsOutputToContain('ledger:sync').assertSuccessful();
        expect(findCommand('ledger:sync')?.kind).toBe('package');
        expect(findCommand('admin:grant')?.kind).toBe('app');
    });
});

describe('schedule', () => {
    it('adds a package’s entries after the panel’s, run by the worker’s runner with the overlap lock', async () => {
        setConfig({ 'serveros.edition': 'cloud' });
        extensions();
        const all = (await buildSchedule()).events().map((e) => e.toJSON());
        // The panel’s 36, single sign-on’s metadata refresh (IdentityServiceProvider), then the package’s.
        expect(all).toHaveLength(39);
        expect(all.at(-1)).toMatchObject({ command: 'artisan ledger:sync', expression: '*/5 * * * *', withoutOverlapping: true, expiresAt_minutes: 10 });

        const schedule = new Schedule();
        await extensions().defineSchedule(schedule);
        const runner = new ScheduleRunner(schedule);
        expect(await runner.tick(new Date('2026-12-07T10:06:00Z'))).toEqual([]);
        const outcomes = await runner.tick(new Date('2026-12-07T10:05:00Z'));
        expect(outcomes.map((o) => o.status)).toEqual(['ran']);
        expect(happened).toEqual(['ledger:sync']);
        // The lock is released after the run.
        const event = schedule.events().at(-1)!;
        expect(await EventMutex.exists(event)).toBe(false);

        // Another server (or a slow run) holds the lock: this one skips.
        await Cache.lock(event.mutexName(), 600).get();
        expect((await runEvent(event, new Date('2026-12-07T10:10:00Z'))).status).toBe('skipped-overlapping');
        expect(happened).toEqual(['ledger:sync']);
    });
});

describe('strings', () => {
    it('translates with a package’s lines, the panel’s line winning', () => {
        extensions();
        withLocale('de', () => {
            expect(__('Ledger')).toBe('Hauptbuch');
            expect(__('Synced :count entries', { count: 3 })).toBe('3 Einträge abgeglichen');
            expect(__('Machines')).toBe('Maschinen');
            expect(has('Ledger')).toBe(true);
        });
        expect(__('Ledger', {}, 'en')).toBe('Ledger');
    });

    it('merges a package’s lines into the front end’s, the panel’s line winning', async () => {
        registerPackage('serveroshq/fake', {
            translations: {
                de: { Ledger: 'Hauptbuch', Machines: 'Paketmaschinen' },
                es: async () => ({ default: { Ledger: 'Libro mayor' } }),
            },
        });
        const de = await loadLanguage('de');
        expect(de.Ledger).toBe('Hauptbuch');
        expect(de.Machines).toBe('Maschinen');
        expect((await loadLanguage('es')).Ledger).toBe('Libro mayor');

        clearPackages();
        expect((await loadLanguage('de')).Ledger).toBeUndefined();
    });
});

describe('model casts', () => {
    it('apply a package’s casts to any model', async () => {
        extensions();
        // Written through the cast and read back through it.
        const machine = await MachineFactory.new().create({ maintenance_reason: ['web', 'db'] as unknown as string });
        const fresh = (await Machine.query().find(machine.id))!;
        expect(fresh.getCasts().maintenance_reason).toBe('array');
        expect(fresh.getRawAttribute('maintenance_reason')).toBe('["web","db"]');
        expect(fresh.getAttribute('maintenance_reason')).toEqual(['web', 'db']);
    });
});
