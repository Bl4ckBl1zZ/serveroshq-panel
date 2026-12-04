/**
 * App\Support\Install\Installer (app/Support/Install/Installer.php): whether a self-hosted install
 * is set up yet, and what the installer's requests need while it isn't. One per process (PHP: a
 * singleton), under the PHP class name in the container.
 *
 * `prepare()` overrides the session and cache for the request it runs in (setRequestConfig): the
 * installer can't keep them in a database that isn't there yet. PHP falls back to its file
 * drivers; this port keeps them in the process (array), which a single Node process keeps across
 * requests.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '@/server/db';
import type { Request } from '@/server/http/Request';
import type { Session } from '@/server/http/session';
import { sessionHandler } from '@/server/http/sessionHandlers';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config, setConfig, setRequestConfig } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Edition } from '@/server/support/Edition';
import { EnvFile } from './EnvFile';
import { SetupCode } from './SetupCode';

type Bag = Record<string, unknown>;

const STEPS = ['code', 'check', 'database', 'address', 'mail', 'owner', 'done'] as const;
export type InstallStep = (typeof STEPS)[number];

const CACHE_KEY = 'install:set-up';

/** The drivers PHP's installer can't use before there's a database, and what it uses instead. */
const STAND_IN = 'array';

const filled = (value: unknown): boolean => value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '');

export class Installer {
    static phpClass = 'App\\Support\\Install\\Installer';

    static readonly STEPS: readonly InstallStep[] = STEPS;

    static readonly SESSION_COOKIE = 'serveros_install';

    private setUp = false;

    private panelSession: Bag | null = null;

    private panelCache: { default: unknown; limiter: unknown } | null = null;

    constructor(
        private readonly code: SetupCode = new SetupCode(),
        private readonly env: EnvFile = new EnvFile(),
    ) {}

    static make(): Installer {
        return app.make<Installer>(Installer.phpClass, () => new Installer());
    }

    async needed(): Promise<boolean> {
        return Edition.selfHosted() && !(await this.isSetUp());
    }

    static docker(): boolean {
        return Boolean(config('serveros.install.docker'));
    }

    async isSetUp(): Promise<boolean> {
        if (this.setUp) return true;

        try {
            if ((await Cache.get(CACHE_KEY)) === true) return (this.setUp = true);
        } catch {
            // no cache yet
        }

        let setUp: boolean;
        try {
            const row = (await db().selectFrom('install_identity').select('set_up_at').where('id', '=', 1).executeTakeFirst()) as { set_up_at?: unknown } | undefined;
            setUp = row !== undefined && row.set_up_at !== null && row.set_up_at !== undefined;
            if (!setUp && (await db().selectFrom('users').select('id').limit(1).executeTakeFirst()) !== undefined) {
                await this.markSetUp();

                return true;
            }
        } catch {
            return (this.setUp = fs.existsSync(this.markerPath()) && fs.statSync(this.markerPath()).isFile());
        }

        if (setUp) await this.remember();

        return (this.setUp = setUp);
    }

    async markSetUp(): Promise<void> {
        await this.record();
        this.code.forget();
        await this.remember();
        this.setUp = true;
    }

    prepare(request: Request): void {
        this.ensureAppKey();

        this.panelSession ??= { ...((config<Bag | null>('session', null) ?? {}) as Bag) };
        setRequestConfig({
            'session.driver': config('session.driver') === 'database' ? STAND_IN : config('session.driver'),
            'session.cookie': Installer.SESSION_COOKIE,
            'session.domain': null,
            'session.secure': request.secure(),
        });

        this.panelCache ??= { default: config('cache.default'), limiter: config('cache.limiter') };
        if (config('cache.default') === 'database') setRequestConfig({ 'cache.default': STAND_IN });
        if (config('cache.limiter') === 'database') setRequestConfig({ 'cache.limiter': STAND_IN });
    }

    handOver(request: Request): void {
        if (this.panelCache !== null) setRequestConfig({ 'cache.default': this.panelCache.default, 'cache.limiter': this.panelCache.limiter });

        const panel = this.panelSession;
        if (panel === null) return;

        // Store::setHandler() and setName(): the same session carries on with the panel's driver and cookie.
        const session = request.session() as Session & { handler: unknown; name: string };
        if ((panel.driver ?? null) !== config('session.driver')) {
            void session.getHandler().destroy(session.getId());
            session.handler = sessionHandler(String(panel.driver ?? ''));
        }
        session.name = String(panel.cookie ?? '');

        setRequestConfig({
            'session.driver': panel.driver ?? null,
            'session.cookie': panel.cookie ?? null,
            'session.domain': panel.domain ?? null,
            'session.secure': panel.secure ?? null,
        });
    }

    ensureAppKey(): void {
        if (filled(config('app.key'))) return;

        if (!this.env.writable() || this.env.managedElsewhere('APP_KEY')) {
            throw new RuntimeException(
                "There's no APP_KEY, and " + this.env.path() + " can't be written to add one. Run npm run artisan -- key:generate, or set APP_KEY where the panel's settings are.",
            );
        }

        const cipher = String(config('app.cipher') ?? 'aes-256-cbc').toLowerCase();
        const key = 'base64:' + crypto.randomBytes(cipher === 'aes-128-cbc' || cipher === 'aes-128-gcm' ? 16 : 32).toString('base64');
        this.env.set({ APP_KEY: key });
        // The encrypter reads app.key on each use, so the new key applies at once.
        setConfig({ 'app.key': key });
    }

    private async record(): Promise<void> {
        const at = now().toDateTimeString();
        const updated = await db().updateTable('install_identity').set({ set_up_at: at } as never).where('id', '=', 1).executeTakeFirst();
        if (Number(updated.numUpdatedRows ?? 0) === 0 && (await db().selectFrom('install_identity').select('id').where('id', '=', 1).executeTakeFirst()) === undefined) {
            await db()
                .insertInto('install_identity')
                .values({ id: 1, install_id: Str.uuid(), created_at: at, set_up_at: at } as never)
                .execute();
        }

        const marker = this.markerPath();
        try {
            if (!fs.existsSync(path.dirname(marker))) fs.mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 });
            fs.writeFileSync(marker, now().toIso8601String() + '\n');
        } catch {
            // @file_put_contents
        }
    }

    private async remember(): Promise<void> {
        try {
            await Cache.forever(CACHE_KEY, true);
        } catch {
            // no cache yet
        }
    }

    private markerPath(): string {
        return SetupCode.directory() + '/set-up';
    }
}
