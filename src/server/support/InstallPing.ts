/**
 * App\Support\InstallPing (app/Support/InstallPing.php): the self-hosted install's daily,
 * anonymous count (install:ping), and where it goes.
 */
import crypto from 'node:crypto';
import { db, driver } from '@/server/db';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { logger } from '@/server/log';
import { fromDateTime } from '@/server/orm/casts';
import fs from 'node:fs';
import { basePath } from '@/server/laravel/paths';
import { Edition } from './Edition';

export const InstallPing = {
    DEFAULT_URL: 'https://serveros.com/api/installs/ping',

    FIELDS: ['install_id', 'version', 'edition', 'licensed', 'workspaces', 'users', 'machines', 'active_machines', 'apps'] as readonly string[],

    PACKAGE_FIELDS: ['licensed'] as readonly string[],

    enabled(): boolean {
        return Edition.selfHosted() && Boolean(config('serveros.telemetry.enabled', true));
    },

    url(): string {
        return String(config('serveros.telemetry.url') || InstallPing.DEFAULT_URL);
    },

    async installId(): Promise<string> {
        const row = { id: 1, install_id: Str.uuid(), created_at: fromDateTime(now()) };
        const q = db().insertInto('install_identity').values(row as never);
        await (driver() === 'pgsql' ? q.onConflict((oc) => oc.doNothing()) : q.ignore()).execute();
        const found = await db().selectFrom('install_identity').select('install_id').where('id', '=', 1).executeTakeFirst();
        return String(found?.install_id ?? '');
    },

    async dailyAt(): Promise<string> {
        let seed = '';
        try {
            const row = await db().selectFrom('install_identity').select('install_id').where('id', '=', 1).executeTakeFirst();
            seed = String(row?.install_id ?? '');
        } catch {
            seed = '';
        }
        if (seed === '') seed = String(config('app.key', '') ?? '');
        const minute = Number.parseInt(crypto.createHash('sha256').update(seed).digest('hex').slice(0, 8), 16) % 1440;
        return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    },

    version(): string {
        const file = String(config('serveros.updates.version_file', basePath('VERSION')) ?? basePath('VERSION'));
        let version = '';
        try {
            version = fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8').trim() : '';
        } catch {
            version = '';
        }
        return version !== '' ? Str.limit(version, 40, '') : 'dev';
    },

    async apps() {
        const { ServiceTemplateCatalog } = await import('./ServiceTemplates/ServiceTemplateCatalog');
        const catalog = ServiceTemplateCatalog.make().all();
        const rows = await db().selectFrom('app_installs').select('template').select((eb) => eb.fn.countAll().as('installs'))
            .groupBy('template').orderBy('template').execute();
        return Object.fromEntries(rows.filter((row) => catalog.has(row.template)).map((row) => [row.template, Number(row.installs)]));
    },

    async payload(): Promise<Record<string, string | number | boolean | Record<string, number>>> {
        const count = async (table: 'workspaces' | 'users' | 'machines', since?: string) => {
            let q = db().selectFrom(table).select((eb) => eb.fn.countAll<number>().as('n'));
            if (since !== undefined) q = q.where('last_seen_at' as never, '>=', since as never);
            return Number((await q.executeTakeFirst())?.n ?? 0);
        };
        const { extensions } = await import('./Extensions/Extensions');
        return {
            install_id: await InstallPing.installId(),
            version: InstallPing.version(),
            edition: String(config('serveros.edition') ?? ''),
            licensed: false,
            workspaces: await count('workspaces'),
            users: await count('users'),
            machines: await count('machines'),
            active_machines: await count('machines', fromDateTime(now().subDays(7)) ?? undefined),
            apps: await InstallPing.apps(),
            ...(await extensions().installStats()),
        };
    },

    async send(): Promise<string | null> {
        let error: string;
        try {
            const response = await Http.timeout(5).connectTimeout(3).withUserAgent('ServerOS install ping').acceptJson().asJson().post(InstallPing.url(), await InstallPing.payload());
            if (response.successful()) return null;
            error = `${InstallPing.url()} answered ${response.status()}.`;
        } catch (e) {
            error = `Couldn't send it: ${e instanceof Error ? e.message : String(e)}`;
        }
        logger().warning(`Install ping: ${error}`);
        return error;
    },
};
