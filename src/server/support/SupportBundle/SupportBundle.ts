/**
 * App\Support\SupportBundle\SupportBundle (app/Support/SupportBundle/SupportBundle.php): a zip a
 * self-hoster can attach to a support request: versions, drivers, a few cheap health checks and
 * the end of the log, with secrets removed.
 *
 * `runtime` names this port's runtime (Node and Next.js) where PHP's names PHP and Laravel.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'kysely';
import { SCHEDULER_HEARTBEAT_KEY } from '@/server/console/schedule';
import { db, driver } from '@/server/db';
import { ConnectionException, Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { basePath, storagePath } from '@/server/laravel/paths';
import { Edition } from '@/server/support/Edition';
import { PanelUpdates } from '@/server/support/Updates/PanelUpdates';
import { Redactor } from './Redactor';
import { ZipWriter } from './ZipWriter';

type Bag = Record<string, unknown>;

const LOG_LINES = 500;

// Read at most this much from the end of the log, so a huge log stays cheap.
const LOG_BYTES = 1_048_576;

const LINE_CHARS = 4_000;

const numeric = (v: unknown): boolean => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)));

/** round($n, 1). */
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** mb_strimwidth($line, 0, $width, '…') for text that is one column a character. */
function strimwidth(line: string, width: number): string {
    const chars = [...line];
    return chars.length <= width ? line : chars.slice(0, width - 1).join('') + '…';
}

/** The version of Next.js this panel runs on, from its package. */
function nextVersion(): string | null {
    for (const dir of [basePath(), process.cwd()]) {
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', 'next', 'package.json'), 'utf8')) as { version?: unknown };
            if (typeof pkg.version === 'string') return pkg.version;
        } catch {
            // not here
        }
    }

    return null;
}

export class SupportBundle {
    static readonly LOG_LINES = LOG_LINES;

    constructor(private readonly redactor: Redactor) {}

    async summary(): Promise<Bag> {
        return this.redactor.array({
            generated_at: now().toIso8601String(),
            panel: {
                version: PanelUpdates.current(),
                latest_known: (await PanelUpdates.lastCheck())?.release?.version ?? null,
                edition: Edition.selfHosted() ? 'self-hosted' : 'cloud',
                docker: Boolean(config('serveros.install.docker')),
                env: String(config('app.env') ?? ''),
                debug: Boolean(config('app.debug')),
                url: String(config('app.url') ?? ''),
                timezone: String(config('app.timezone') ?? ''),
            },
            runtime: {
                node: process.versions.node,
                next: nextVersion(),
                os: `${os.type()} ${os.release()}`,
                extensions: Object.keys(process.versions),
            },
            drivers: {
                database: String(config('database.default') ?? ''),
                queue: String(config('queue.default') ?? ''),
                mail: String(config('mail.default') ?? ''),
                cache: String(config('cache.default') ?? ''),
                sessions: String(config('session.driver') ?? ''),
                logging: String(config('logging.default') ?? ''),
                filesystem: String(config('filesystems.default') ?? ''),
            },
            health: {
                database: await this.database(),
                scheduler: await this.scheduler(),
                queue: await this.queue(),
                disk: this.disk(),
                storage: this.storage(),
                gateway: await this.gateway(),
            },
        });
    }

    logTail(lines = LOG_LINES): string[] {
        const file = this.logPath();
        if (file === null) return [];

        let chunk: string;
        let offset: number;
        try {
            const size = fs.statSync(file).size;
            offset = Math.max(0, size - LOG_BYTES);
            const handle = fs.openSync(file, 'r');
            try {
                const buffer = Buffer.alloc(size - offset);
                fs.readSync(handle, buffer, 0, buffer.length, offset);
                chunk = buffer.toString('utf8');
            } finally {
                fs.closeSync(handle);
            }
        } catch {
            return [];
        }

        const all = chunk.replace(/[\r\n]+$/, '').split(/\r\n|\n|\r/);
        if (offset > 0) all.shift(); // the first line was cut in half

        const tail = all.slice(-lines).map((line) => strimwidth(line, LINE_CHARS));

        // Redact the tail as one text, so a secret spread over lines (a private key) goes whole.
        return this.redactor.text(tail.join('\n')).split('\n');
    }

    /** Writes the bundle to a temporary zip and returns its path. */
    async zip(): Promise<string> {
        const file = path.join(os.tmpdir(), 'serveros-support' + crypto.randomBytes(6).toString('hex'));
        const zip = new ZipWriter();
        zip.addFromString('summary.json', JSON.stringify(await this.summary(), null, 4));
        const log = this.logTail();
        zip.addFromString('laravel.log', log.length === 0 ? 'No log yet.\n' : log.join('\n') + '\n');
        zip.addFromString('README.txt', `ServerOS support bundle.\nPasswords, keys, tokens and cookies are replaced with ${Redactor.MASK}. Check the files before you share them.\n`);
        try {
            fs.writeFileSync(file, zip.toBuffer(), { mode: 0o600 });
        } catch {
            throw new Error('Could not write the support bundle.');
        }

        return file;
    }

    private logPath(): string | null {
        const file = String(config('logging.channels.single.path', storagePath('logs/laravel.log')) ?? '');
        try {
            if (fs.statSync(file).isFile()) {
                fs.accessSync(file, fs.constants.R_OK);
                return file;
            }
        } catch {
            // not there: try the daily files
        }
        // The daily channel writes laravel-YYYY-MM-DD.log next to it.
        const dir = path.dirname(file);
        const stem = path.basename(file, path.extname(file));
        let daily: string[] = [];
        try {
            daily = fs
                .readdirSync(dir)
                .filter((name) => name.startsWith(stem + '-') && name.endsWith('.log'))
                .map((name) => path.join(dir, name))
                .sort()
                .reverse();
        } catch {
            daily = [];
        }

        return daily[0] ?? null;
    }

    private async database(): Promise<Bag> {
        try {
            const started = process.hrtime.bigint();
            await sql`select 1`.execute(db());
            const name = driver();
            let server: string | null = null;
            try {
                const query = name === 'sqlite' ? sql<{ v: string }>`select sqlite_version() as v` : name === 'pgsql' ? sql<{ v: string }>`show server_version` : sql<{ v: string }>`select version() as v`;
                const row = (await query.execute(db())).rows[0] as Bag | undefined;
                server = row === undefined ? null : String(Object.values(row)[0] ?? '');
            } catch {
                server = null;
            }

            return { ok: true, driver: name, server, ms: round1(Number(process.hrtime.bigint() - started) / 1e6) };
        } catch (e) {
            return { ok: false, driver: String(config('database.default') ?? ''), error: e instanceof Error ? e.message : String(e) };
        }
    }

    private async scheduler(): Promise<Bag> {
        let beat: unknown = null;
        try {
            beat = await Cache.get(SCHEDULER_HEARTBEAT_KEY);
        } catch {
            beat = null;
        }
        if (!numeric(beat)) return { ok: false, last_run: null };
        const at = Math.trunc(Number(beat));

        return { ok: at > now().subMinutes(3).getTimestamp(), last_run: now().setTimestamp(at).toIso8601String() };
    }

    private async queue(): Promise<Bag> {
        const count = async (table: 'jobs' | 'failed_jobs'): Promise<number | null> => {
            try {
                const row = await db()
                    .selectFrom(table)
                    .select((eb) => eb.fn.countAll<number>().as('n'))
                    .executeTakeFirst();
                return Number(row?.n ?? 0);
            } catch {
                return null;
            }
        };

        return {
            driver: String(config('queue.default') ?? ''),
            waiting: config('queue.default') === 'database' ? await count('jobs') : null,
            failed: await count('failed_jobs'),
            last_run: 'not tracked',
        };
    }

    private disk(): Bag {
        let free: number | null = null;
        let total: number | null = null;
        try {
            const stats = fs.statfsSync(storagePath());
            free = stats.bavail * stats.bsize;
            total = stats.blocks * stats.bsize;
        } catch {
            free = null;
            total = null;
        }

        return {
            free_bytes: free,
            total_bytes: total,
            free_percent: free === null || !total ? null : round1((free / total) * 100),
        };
    }

    private storage(): Record<string, boolean> {
        const folders: Record<string, boolean> = {};
        // Laravel's bootstrap/cache was here too; the Node panel has none.
        for (const folder of ['storage/app', 'storage/framework/cache', 'storage/framework/views', 'storage/logs']) {
            try {
                folders[folder] = fs.statSync(basePath(folder)).isDirectory();
                fs.accessSync(basePath(folder), fs.constants.W_OK);
            } catch {
                folders[folder] = false;
            }
        }

        return folders;
    }

    private async gateway(): Promise<Bag> {
        const base = config<unknown>('daemon.gateway_internal_url');
        if (typeof base !== 'string' || base === '') return { configured: false };

        try {
            // Any answer means the panel can reach it; the root path needs no secret.
            const status = (await Http.timeout(3).connectTimeout(2).get(base.replace(/\/+$/, '') + '/')).status();

            return { configured: true, url: base, reachable: true, status };
        } catch (e) {
            if (e instanceof ConnectionException) return { configured: true, url: base, reachable: false, error: e.message };
            throw e;
        }
    }
}
