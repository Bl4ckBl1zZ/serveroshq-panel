/**
 * App\Support\Install\ServerChecks (app/Support/Install/ServerChecks.php): what the installer
 * checks about the server before it goes on. The same seven checks; the runtime ones ask about
 * this port's runtime (Node and its database drivers) where PHP's ask about PHP and its extensions.
 */
import fs from 'node:fs';
import { SCHEDULER_HEARTBEAT_KEY } from '@/server/console/schedule';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { basePath } from '@/server/laravel/paths';
import { DatabaseSetup } from './DatabaseSetup';
import { EnvFile } from './EnvFile';
import { Installer } from './Installer';

export type CheckStatus = 'ok' | 'warn' | 'fail';

export interface ServerCheck {
    key: string;
    label: string;
    status: CheckStatus;
    detail: string;
    fix: string | null;
    command: string | null;
}

const MIN_NODE = '22.0.0';

const numeric = (v: unknown): boolean => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)));

/** version_compare($a, $b, '>='). */
function atLeast(version: string, minimum: string): boolean {
    const a = version.split('.').map((part) => Number.parseInt(part, 10) || 0);
    const b = minimum.split('.').map((part) => Number.parseInt(part, 10) || 0);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
    }

    return true;
}

const ok = (key: string, label: string, detail: string): ServerCheck => ({ key, label, status: 'ok', detail, fix: null, command: null });
const warn = (key: string, label: string, detail: string, fix: string, command: string | null = null): ServerCheck => ({ key, label, status: 'warn', detail, fix, command });
const fail = (key: string, label: string, detail: string, fix: string, command: string | null = null): ServerCheck => ({ key, label, status: 'fail', detail, fix, command });

export class ServerChecks {
    static readonly MIN_NODE = MIN_NODE;

    constructor(private readonly env: EnvFile = new EnvFile()) {}

    async run(): Promise<ServerCheck[]> {
        const docker = Installer.docker();
        const checks: ServerCheck[] = [];
        const version = process.versions.node;

        checks.push(
            atLeast(version, MIN_NODE)
                ? ok('php', 'Node.js', version + '.')
                : fail('php', 'Node.js', `${version} is too old: ServerOS needs ${MIN_NODE} or newer.`, 'Install Node.js 22 or newer, then restart the panel.'),
        );

        const missing = (await Promise.all(ServerChecks.MODULES.map(async (name) => ((await ServerChecks.loads(name)) ? null : name)))).filter((name): name is string => name !== null);
        checks.push(
            missing.length === 0
                ? ok('extensions', 'Modules', 'All there.')
                : fail('extensions', 'Modules', 'Missing: ' + missing.join(', ') + '.', 'Install the panel’s packages again, then restart it:', 'npm ci --omit=dev'),
        );

        const drivers = await DatabaseSetup.availableDrivers();
        const usable = (['pgsql', 'mysql', 'sqlite'] as const).filter((driver) => drivers[driver]);
        checks.push(
            usable.length > 0
                ? ok('drivers', 'Database drivers', 'The panel can talk to ' + usable.map((driver) => DatabaseSetup.LABELS[driver]).join(', ') + '.')
                : fail('drivers', 'Database drivers', "The panel can't talk to any database yet.", 'Install the panel’s packages again, then restart it:', 'npm ci --omit=dev'),
        );

        // PHP also checked bootstrap/cache, Laravel's own cache. The Node panel has none, and in the
        // image the app folder is root's, so asking for it failed every Docker install.
        const folders = ServerChecks.FOLDERS;
        const unwritable = folders.filter((folder) => !ServerChecks.writableFolder(basePath(folder)));
        checks.push(
            unwritable.length === 0
                ? ok('folders', 'Folders', 'storage can be written to.')
                : fail(
                      'folders',
                      'Folders',
                      "The panel can't write to " + unwritable.join(', ') + '.',
                      "Give the panel's user those folders, for example:",
                      'chown -R www-data:www-data ' + basePath('storage'),
                  ),
        );

        checks.push(
            this.env.writable()
                ? ok('settings', 'Settings file', 'The installer can save its settings to ' + this.env.path() + '.')
                : docker
                  ? warn('settings', 'Settings file', "The installer can't save settings in this container.", 'Make sure the storage volume is mounted, then restart the panel.')
                  : warn(
                        'settings',
                        'Settings file',
                        "The installer can't write " + this.env.path() + ", so it can't save the database, address or email settings.",
                        "Let the web server's user write it (or set them yourself and come back):",
                        'chown www-data ' + this.env.path(),
                    ),
        );

        const queue = String(config('queue.default') ?? '');
        checks.push(
            docker
                ? ok('queue', 'Queue', 'Runs in its own container (queue).')
                : queue === 'sync'
                  ? warn(
                        'queue',
                        'Queue',
                        'QUEUE_CONNECTION is sync, so background work runs inside page loads and emails can make pages slow.',
                        'Set QUEUE_CONNECTION=database (or redis) in .env, and keep the worker running as a systemd service:',
                        'node --import tsx worker/index.ts',
                    )
                  : warn('queue', 'Queue', 'Background work (jobs for your machines, emails, alerts) needs a worker.', 'Keep one running as a systemd service, from ' + basePath() + ':', 'node --import tsx worker/index.ts'),
        );

        checks.push(
            (await this.schedulerRunning())
                ? ok('scheduler', 'Scheduler', docker ? 'Runs in its own container (scheduler).' : "It's running.")
                : docker
                  ? ok('scheduler', 'Scheduler', 'Runs in its own container (scheduler).')
                  : warn('scheduler', 'Scheduler', 'Monitors, backups and workflows run on a timer.', 'The worker runs it. Keep one running as a systemd service, from ' + basePath() + ':', 'node --import tsx worker/index.ts'),
        );

        return checks;
    }

    /** The folders the panel writes to, under the app folder. */
    static readonly FOLDERS = ['storage/app', 'storage/framework/cache', 'storage/framework/sessions', 'storage/framework/views', 'storage/logs'];

    /** What the panel can't run without (PHP: its extensions). */
    static readonly MODULES = ['kysely', 'bcryptjs'];

    static passed(checks: { status: string }[]): boolean {
        return !checks.some((check) => check.status === 'fail');
    }

    /** Literal imports, so the bundler keeps them. */
    private static async loads(name: string): Promise<boolean> {
        try {
            if (name === 'kysely') await import('kysely');
            else if (name === 'bcryptjs') await import('bcryptjs');
            else return false;
            return true;
        } catch {
            return false;
        }
    }

    private async schedulerRunning(): Promise<boolean> {
        try {
            const beat = await Cache.get(SCHEDULER_HEARTBEAT_KEY);

            return numeric(beat) && Math.trunc(Number(beat)) > now().subMinutes(3).getTimestamp();
        } catch {
            return false;
        }
    }

    private static writableFolder(p: string): boolean {
        try {
            if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true, mode: 0o775 });
            if (!fs.statSync(p).isDirectory()) return false;
            fs.accessSync(p, fs.constants.W_OK);
            return true;
        } catch {
            return false;
        }
    }
}
