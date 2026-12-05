/**
 * The framework commands the app relies on: queue:work and friends (queue:restart too),
 * schedule:run / schedule:work / schedule:list, model:prune (scheduled for ChatPost), migrate
 * and migrate:rollback / status / fresh / reset, and what the self-hosted entrypoint runs
 * (optimize, config:clear, storage:link, cache:clear), and list.
 *
 *   tsx src/server/console/cli.ts queue:work --sleep=1 --tries=3 --max-time=3600
 *   tsx src/server/console/cli.ts schedule:list
 */
import { config } from '@/server/laravel/config';
import { nowMs } from '@/server/laravel/clock';
import { resolveMorph } from '@/server/orm/Model';
import type { CommandContext, CommandModule } from './Command';

/** Set by SIGTERM/SIGINT handlers (cli.ts, worker/index.ts): long-running commands stop. */
export const workerSignals = { stopping: false };

const QUEUE_WORK = `queue:work
    {connection? : The name of the queue connection to work}
    {--name=default : The name of the worker}
    {--queue= : The names of the queues to work}
    {--daemon : Run the worker in daemon mode (Deprecated)}
    {--once : Only process the next job on the queue}
    {--stop-when-empty : Stop when the queue is empty}
    {--delay=0 : The number of seconds to delay failed jobs (Deprecated)}
    {--backoff=0 : The number of seconds to wait before retrying a job that encountered an uncaught exception}
    {--max-jobs=0 : The number of jobs to process before stopping}
    {--max-time=0 : The maximum number of seconds the worker should run}
    {--force : Force the worker to run even in maintenance mode}
    {--memory=128 : The memory limit in megabytes}
    {--sleep=3 : The number of seconds to sleep when no job is available}
    {--rest=0 : The number of seconds to rest between jobs}
    {--timeout=60 : The number of seconds a child process can run}
    {--tries=1 : The number of times to attempt a job before logging it failed}`;

async function queueWork(cmd: CommandContext): Promise<number> {
    await import('@/server/queue/registries');
    const { Worker } = await import('@/server/queue/Worker');
    const { Queue } = await import('@/server/queue/QueueManager');
    const { QueueEvents } = await import('@/server/queue/QueueJob');
    const connection = (cmd.argument('connection') as string | null) || Queue.realManager().getDefaultDriver();
    const queue = (cmd.option('queue') as string | null) || String(config(`queue.connections.${connection}.queue`, 'default') ?? 'default');
    const options = {
        sleep: Number(cmd.option('sleep')),
        maxTries: Number(cmd.option('tries')),
        timeout: Number(cmd.option('timeout')),
        backoff: String(cmd.option('backoff')),
        maxTime: Number(cmd.option('max-time')),
        maxJobs: Number(cmd.option('max-jobs')),
        stopWhenEmpty: cmd.option('stop-when-empty') === true,
        rest: Number(cmd.option('rest')),
    };
    const stamp = () => new Date(nowMs()).toISOString().replace('T', ' ').slice(0, 19);
    const offs = [
        QueueEvents.on('processing', (job) => cmd.line(`  ${stamp()} ${job.resolveName()} RUNNING`)),
        QueueEvents.on('processed', (job) => cmd.line(`  ${stamp()} ${job.resolveName()} DONE`)),
        QueueEvents.on('failed', (job) => cmd.line(`  ${stamp()} ${job.resolveName()} FAIL`)),
    ];
    try {
        const worker = new Worker();
        if (cmd.option('once') === true) {
            await worker.runNextJob(connection, queue, options);
            // As the daemon: a job that ran past its timeout may still be running, so exit with an error.
            return worker.timedOut ? 1 : 0;
        }
        cmd.components.info(`Processing jobs from the [${queue}] queue.`);
        const exit = await worker.daemon(connection, queue, options, () => workerSignals.stopping);
        // A job ran past its timeout: exit with an error, as PHP's worker kills itself (EXIT_ERROR).
        return exit === 'timeout' ? 1 : 0;
    } finally {
        for (const off of offs) off();
    }
}

async function queueFailed(cmd: CommandContext): Promise<number> {
    const { FailedJobs } = await import('@/server/queue/FailedJobs');
    const rows = await FailedJobs.all();
    if (rows.length === 0) {
        cmd.components.info('No failed jobs found.');
        return 0;
    }
    for (const row of rows) {
        let name = 'Unknown';
        try {
            name = (JSON.parse(row.payload) as { displayName?: string }).displayName ?? name;
        } catch {
            // keep Unknown
        }
        cmd.components.twoColumnDetail(`${row.failed_at} ${row.uuid}`, `${row.connection}@${row.queue} ${name}`);
    }
    return 0;
}

async function queueRetry(cmd: CommandContext): Promise<number> {
    const { FailedJobs } = await import('@/server/queue/FailedJobs');
    const { Queue } = await import('@/server/queue/QueueManager');
    const ids = (cmd.argument('id') as string[]) ?? [];
    const queue = cmd.option('queue') as string | null;
    // As Laravel's getJobIds: `all` first, then every failed job of --queue, then the ids given.
    const rows = ids.includes('all')
        ? await FailedJobs.all()
        : queue
          ? (await FailedJobs.all()).filter((r) => r.queue === queue)
          : (await Promise.all(ids.map((id) => FailedJobs.find(id)))).filter((r) => r !== null);
    if (rows.length === 0) {
        cmd.components.info('No retryable jobs found.');
        return 0;
    }
    for (const row of rows) {
        const payload = JSON.parse(row.payload) as Record<string, unknown>;
        // A retried job starts its attempts over (Laravel resets them via the payload).
        await Queue.realManager().connection(row.connection).pushRaw(JSON.stringify(payload), row.queue);
        await FailedJobs.forget(row.uuid);
        await cmd.components.task(`${String(payload.displayName ?? row.uuid)}`);
    }
    return 0;
}

async function queueForget(cmd: CommandContext): Promise<number> {
    const { FailedJobs } = await import('@/server/queue/FailedJobs');
    if (await FailedJobs.forget(cmd.argument('id') as string)) {
        cmd.components.info('Failed job deleted successfully.');
        return 0;
    }
    cmd.components.error(`No failed job matches the given ID [${String(cmd.argument('id'))}].`);
    return 1;
}

async function queueFlush(cmd: CommandContext): Promise<number> {
    const { FailedJobs } = await import('@/server/queue/FailedJobs');
    const hours = cmd.option('hours');
    await FailedJobs.flush(hours === null ? null : Number(hours));
    cmd.components.info(hours === null ? 'All failed jobs deleted successfully.' : `All jobs that failed more than ${String(hours)} hours ago have been deleted successfully.`);
    return 0;
}

async function queueClear(cmd: CommandContext): Promise<number> {
    const { Queue } = await import('@/server/queue/QueueManager');
    const connection = (cmd.argument('connection') as string | null) || Queue.realManager().getDefaultDriver();
    const queue = (cmd.option('queue') as string | null) || String(config(`queue.connections.${connection}.queue`, 'default') ?? 'default');
    const count = await Queue.realManager().connection(connection).clear(queue);
    cmd.components.info(`Cleared ${count} ${count === 1 ? 'job' : 'jobs'} from the [${queue}] queue.`);
    return 0;
}

async function scheduleRun(cmd: CommandContext): Promise<number> {
    const { buildSchedule, ScheduleRunner } = await import('./schedule');
    const runner = new ScheduleRunner(await buildSchedule());
    const outcomes = await runner.tick(new Date(nowMs()));
    if (outcomes.length === 0) cmd.components.info('No scheduled commands are ready to run.');
    for (const o of outcomes) {
        const label = o.event.command ?? o.event.description ?? 'Closure';
        cmd.components.twoColumnDetail(label, o.status === 'ran' ? `exit ${o.exitCode}` : o.status);
    }
    return 0;
}

async function scheduleWork(cmd: CommandContext): Promise<number> {
    const { buildSchedule, ScheduleRunner } = await import('./schedule');
    const { report } = await import('@/server/log');
    const runner = new ScheduleRunner(await buildSchedule());
    cmd.components.info('Running scheduled tasks.');
    while (!workerSignals.stopping) {
        void runner.tick(new Date(nowMs())).catch(report);
        await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000)));
    }
    return 0;
}

async function scheduleList(cmd: CommandContext): Promise<number> {
    const { buildSchedule } = await import('./schedule');
    const { CronExpressionParser } = await import('cron-parser');
    const schedule = await buildSchedule();
    for (const e of schedule.events()) {
        const next = CronExpressionParser.parse(e.expression, { tz: e.timezone, currentDate: new Date(nowMs()) }).next().toDate();
        const label = e.command ? `php ${e.command}` : `Closure${e.description ? ` (${e.description})` : ''}`;
        const repeat = e.repeatSeconds ? ` (every ${e.repeatSeconds}s)` : '';
        cmd.components.twoColumnDetail(`${e.expression.padEnd(12)} ${label}${repeat}`, `Next Due: ${next.toISOString()}`);
    }
    return 0;
}

/**
 * schedule:clear-cache (ScheduleClearCacheCommand): delete every event's overlap lock. For a
 * scheduler that was stopped mid-run, the PHP one included: its locks have the same names, and a
 * daily task's lock would otherwise hold it back for up to a day.
 */
async function scheduleClearCache(cmd: CommandContext): Promise<number> {
    const { buildSchedule, EventMutex } = await import('./schedule');
    let cleared = false;
    for (const e of (await buildSchedule()).events()) {
        if (await EventMutex.exists(e)) {
            cmd.components.info(`Deleting mutex for [${e.command ? `php ${e.command}` : (e.description ?? 'Closure')}]`);
            await EventMutex.forget(e);
            cleared = true;
        }
    }
    if (!cleared) cmd.components.info('No mutex files were found.');
    return 0;
}

const MODEL_PRUNE = `model:prune
    {--model=* : Class names of the models to be pruned}
    {--except=* : Class names of the models to be excluded from pruning}
    {--path=* : Absolute path(s) to directories where models are located}
    {--chunk=1000 : The number of models to retrieve per chunk of models to be deleted}
    {--pretend : Display the number of prunable records found instead of deleting them}`;

/**
 * model:prune for models ported with a `prunable()` instance method returning a query.
 * `static massPrunable = true` (MassPrunable) deletes in chunks with one query each;
 * otherwise (Prunable) each model's `pruning()` runs before it's deleted.
 */
async function modelPrune(cmd: CommandContext): Promise<number> {
    const { CommandNotPortedException } = await import('./kernel');
    const names = ((cmd.option('model') as string[]) ?? []).filter((m) => !((cmd.option('except') as string[]) ?? []).includes(m));
    if (names.length === 0) {
        cmd.components.info('No prunable models found.');
        return 0;
    }
    const chunk = Number(cmd.option('chunk')) || 1000;
    for (const name of names) {
        const cls = resolveMorph(name);
        const probe = cls ? (new cls() as unknown as { prunable?: () => unknown }) : null;
        if (!cls || typeof probe?.prunable !== 'function') throw new CommandNotPortedException(`model:prune --model=${name}`);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const query = () => probe.prunable!() as any;
        if (cmd.option('pretend') === true) {
            const count = Number(await query().count());
            cmd.components.info(count === 0 ? `No prunable [${name}] records found.` : `${count} [${name}] records will be pruned.`);
            continue;
        }
        let total = 0;
        const key = (probe as unknown as { getKeyName(): string }).getKeyName();
        if ((cls as unknown as { massPrunable?: boolean }).massPrunable) {
            for (;;) {
                const ids = (await query().limit(chunk).pluck(key)) as unknown[];
                if (ids.length === 0) break;
                total += Number(await cls.query().whereIn(key, ids).delete());
            }
        } else {
            for (;;) {
                const models = (await query().limit(chunk).get()) as { pruning?: () => unknown; delete(): Promise<unknown> }[];
                if (models.length === 0) break;
                for (const model of models) {
                    if (typeof model.pruning === 'function') await model.pruning();
                    await model.delete();
                    total++;
                }
            }
        }
        if (total === 0) cmd.components.info(`No prunable [${name}] records found.`);
        else cmd.components.twoColumnDetail(name, `${total} records`);
    }
    return 0;
}

/**
 * migrate and migrate:rollback over Laravel's `migrations` table: the port's own migrations
 * (the baseline) first, then in name order the Laravel migrations ported with a down()
 * (db/laravelMigrations) and the packages' (Extensions::addMigrations). `npm run migrate`
 * (db/cli.ts) runs the same.
 */
async function packageMigrations() {
    const { extensions } = await import('@/server/support/Extensions/Extensions');
    return extensions().migrations();
}

async function confirmProduction(cmd: CommandContext): Promise<boolean> {
    if (config('app.env') !== 'production' || cmd.option('force') === true) return true;
    cmd.components.warn('The application is in production. Run it again with --force to go ahead.');
    return false;
}

async function migrate(cmd: CommandContext): Promise<number> {
    if (!(await confirmProduction(cmd))) return 1;
    const { db } = await import('@/server/db');
    const { migrateAll } = await import('@/server/db/migrator');
    const names = await migrateAll(db(), await packageMigrations());
    if (names.length === 0) {
        cmd.components.info('Nothing to migrate.');
        return 0;
    }
    cmd.components.info('Running migrations.');
    for (const name of names) cmd.components.twoColumnDetail(name, 'DONE');
    return 0;
}

async function migrateRollback(cmd: CommandContext): Promise<number> {
    if (!(await confirmProduction(cmd))) return 1;
    const { db } = await import('@/server/db');
    const { lastBatchSize, rollbackLaravelMigrations, MigrationNotPortedError } = await import('@/server/db/laravelMigrations');
    let steps = Number(cmd.option('step')) || 0;
    // No --step: the last batch.
    if (steps <= 0) steps = await lastBatchSize(db());
    let names: string[];
    try {
        names = await rollbackLaravelMigrations(db(), steps, await packageMigrations());
    } catch (e) {
        if (!(e instanceof MigrationNotPortedError)) throw e;
        cmd.components.error(e.message);
        return 1;
    }
    if (names.length === 0) {
        cmd.components.info('Nothing to rollback.');
        return 0;
    }
    cmd.components.info('Rolling back migrations.');
    for (const name of names) cmd.components.twoColumnDetail(name, 'DONE');
    return 0;
}

/**
 * migrate:status: Laravel's `migrations` table (what ran, by batch) and the ported Laravel and
 * package migrations not run yet, then the port's own migrations (the baseline).
 */
async function migrateStatus(cmd: CommandContext): Promise<number> {
    const { db } = await import('@/server/db');
    const { listTables, migrationStatus } = await import('@/server/db/migrator');
    const { withPackageMigrations } = await import('@/server/db/laravelMigrations');
    if (!(await listTables(db())).includes('migrations')) {
        cmd.components.error('Migration table not found.');
        return 1;
    }
    const rows = await db().selectFrom('migrations').select(['migration', 'batch']).orderBy('batch').orderBy('migration').execute();
    const ran = new Set(rows.map((r) => String(r.migration)));
    cmd.components.twoColumnDetail('Migration name', 'Batch / Status');
    for (const r of rows) cmd.components.twoColumnDetail(String(r.migration), `[${r.batch}] Ran`);
    for (const name of Object.keys(withPackageMigrations(await packageMigrations())).sort()) if (!ran.has(name)) cmd.components.twoColumnDetail(name, 'Pending');
    for (const m of await migrationStatus(db())) cmd.components.twoColumnDetail(`${m.name} (port)`, m.ran ? 'Ran' : 'Pending');
    return 0;
}

/** migrate:fresh: drop every table, then migrate. */
async function migrateFresh(cmd: CommandContext): Promise<number> {
    if (!(await confirmProduction(cmd))) return 1;
    const { db } = await import('@/server/db');
    const { dropAllTables } = await import('@/server/db/migrator');
    await cmd.components.task('Dropping all tables', async () => {
        await dropAllTables(db());
    });
    return migrate(cmd);
}

/**
 * migrate:reset: roll back every migration. Laravel ends with an empty `migrations` table and
 * nothing else; most migrations are only in the port's baseline (no down() of their own), so
 * this drops every table and leaves that empty table, the same end state.
 */
async function migrateReset(cmd: CommandContext): Promise<number> {
    if (!(await confirmProduction(cmd))) return 1;
    const { db } = await import('@/server/db');
    const { dropAllTables, listTables } = await import('@/server/db/migrator');
    if (!(await listTables(db())).includes('migrations')) {
        cmd.components.warn('Migration table not found.');
        return 1;
    }
    const names = (await db().selectFrom('migrations').select('migration').orderBy('batch', 'desc').orderBy('migration', 'desc').execute()).map((r) => String(r.migration));
    if (names.length === 0) {
        cmd.components.info('Nothing to rollback.');
        return 0;
    }
    await dropAllTables(db());
    const { dialectOf } = await import('@/server/db/migrations/dialect');
    // Postgres has no auto_increment: Laravel's increments() is a serial there.
    const pgsql = dialectOf(db()) === 'pgsql';
    await db()
        .schema.createTable('migrations')
        .addColumn('id', pgsql ? 'serial' : 'integer', (c) => (pgsql ? c.primaryKey() : c.primaryKey().autoIncrement()))
        .addColumn('migration', 'varchar(255)', (c) => c.notNull())
        .addColumn('batch', 'integer', (c) => c.notNull())
        .execute();
    cmd.components.info('Rolling back migrations.');
    for (const name of names) cmd.components.twoColumnDetail(name, 'DONE');
    return 0;
}

/** optimize: Laravel caches config, events, routes and views; the port has nothing to cache. */
async function optimize(cmd: CommandContext): Promise<number> {
    cmd.components.info('Caching framework bootstrap, configuration, and metadata.');
    for (const part of ['config', 'events', 'routes', 'views']) cmd.components.twoColumnDetail(part, 'DONE');
    return 0;
}

/** cache:clear: flush the default (or named) cache store. */
async function cacheClear(cmd: CommandContext): Promise<number> {
    const { Cache } = await import('@/server/laravel/cache');
    const store = (cmd.argument('store') as string | null) || null;
    await Cache.store(store).flush();
    cmd.components.info('Application cache cleared successfully.');
    return 0;
}

/**
 * key:generate: a new APP_KEY (`base64:` and 32 random bytes, as Laravel writes it) in the
 * app root's .env, or printed with --show. In production it needs --force, like Laravel's.
 */
async function keyGenerate(cmd: CommandContext): Promise<number> {
    const fs = await import('node:fs');
    const { basePath } = await import('@/server/laravel/paths');
    const { Encrypter } = await import('@/server/laravel/encrypter');
    const key = Encrypter.generateKey();
    if (cmd.option('show') === true) {
        cmd.output.writeln(key);
        return 0;
    }
    const current = config<string | null>('app.key');
    if (current && !(await confirmProduction(cmd))) return 1;
    const file = basePath('.env');
    const env = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (env === null || !/^APP_KEY=.*$/m.test(env)) {
        cmd.components.error('Unable to set application key. No APP_KEY variable was found in the .env file.');
        return 1;
    }
    fs.writeFileSync(file, env.replace(/^APP_KEY=.*$/m, () => `APP_KEY=${key}`));
    process.env.APP_KEY = key;
    const { setConfig } = await import('@/server/laravel/config');
    setConfig({ 'app.key': key });
    cmd.components.info('Application key set successfully.');
    return 0;
}

/** storage:link: the links in config('filesystems.links') (public/storage -> storage/app/public). */
async function storageLink(cmd: CommandContext): Promise<number> {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { basePath } = await import('@/server/laravel/paths');
    const links = (config<Record<string, string> | undefined>('filesystems.links') ?? {}) as Record<string, string>;
    const relative = cmd.option('relative') === true;
    const force = cmd.option('force') === true;
    const shown = (p: string) => path.relative(basePath(), p) || p;
    for (const [link, target] of Object.entries(links)) {
        let exists = false;
        try {
            fs.lstatSync(link);
            exists = true;
        } catch {
            exists = false;
        }
        if (exists && !force) {
            cmd.components.error(`The [${shown(link)}] link already exists.`);
            continue;
        }
        if (exists) fs.rmSync(link, { force: true, recursive: false });
        fs.mkdirSync(path.dirname(link), { recursive: true });
        fs.symlinkSync(relative ? path.relative(path.dirname(link), target) : target, link);
        cmd.components.info(`The [${shown(link)}] link has been connected to [${shown(target)}].`);
    }
    return 0;
}

async function listCommands(cmd: CommandContext): Promise<number> {
    const { allCommands, isCommandPorted } = await import('./kernel');
    for (const c of allCommands()) {
        const ported = await isCommandPorted(c.name);
        cmd.components.twoColumnDetail(`${c.name}${ported ? '' : ' (not ported)'}`, c.description);
    }
    return 0;
}

export const frameworkCommands: Record<string, CommandModule> = {
    'queue:work': { signature: QUEUE_WORK, description: 'Start processing jobs on the queue as a daemon', handle: queueWork },
    'queue:failed': { signature: 'queue:failed', description: 'List all of the failed queue jobs', handle: queueFailed },
    'queue:retry': {
        signature: 'queue:retry {id?* : The ID of the failed job or "all" to retry all jobs} {--queue= : Retry all of the failed jobs for the specified queue}',
        description: 'Retry a failed queue job',
        handle: queueRetry,
    },
    'queue:forget': { signature: 'queue:forget {id : The ID of the failed job}', description: 'Delete a failed queue job', handle: queueForget },
    'queue:flush': { signature: 'queue:flush {--hours= : The number of hours to retain failed job data}', description: 'Flush all of the failed queue jobs', handle: queueFlush },
    'queue:clear': {
        signature: 'queue:clear {connection? : The name of the queue connection to clear} {--queue= : The name of the queue to clear} {--force}',
        description: 'Delete all of the jobs from the specified queue',
        handle: queueClear,
    },
    'queue:restart': {
        signature: 'queue:restart',
        description: 'Restart queue worker daemons after their current job',
        handle: async (cmd) => {
            const { Cache } = await import('@/server/laravel/cache');
            const { QUEUE_RESTART_KEY } = await import('@/server/queue/Worker');
            const { time } = await import('@/server/laravel/clock');
            await Cache.forever(QUEUE_RESTART_KEY, time());
            cmd.components.info('Broadcasting queue restart signal.');
            return 0;
        },
    },
    'schedule:run': { signature: 'schedule:run', description: 'Run the scheduled commands', handle: scheduleRun },
    'schedule:work': { signature: 'schedule:work', description: 'Start the schedule worker', handle: scheduleWork },
    'schedule:list': { signature: 'schedule:list', description: 'List all scheduled tasks', handle: scheduleList },
    'schedule:clear-cache': { signature: 'schedule:clear-cache', description: 'Delete the cached mutex files created by scheduler', handle: scheduleClearCache },
    'model:prune': { signature: MODEL_PRUNE, description: 'Prune models that are no longer needed', handle: modelPrune },
    list: { signature: 'list', description: 'List commands', handle: listCommands },
    migrate: { signature: 'migrate {--force : Force the operation to run when in production}', description: 'Run the database migrations', handle: migrate },
    'migrate:rollback': {
        signature: 'migrate:rollback {--step= : The number of migrations to be reverted} {--force : Force the operation to run when in production}',
        description: 'Rollback the last database migration',
        handle: migrateRollback,
    },
    'migrate:status': { signature: 'migrate:status', description: 'Show the status of each migration', handle: migrateStatus },
    'migrate:fresh': {
        signature: 'migrate:fresh {--force : Force the operation to run when in production}',
        description: 'Drop all tables and re-run all migrations',
        handle: migrateFresh,
    },
    'migrate:reset': {
        signature: 'migrate:reset {--force : Force the operation to run when in production}',
        description: 'Rollback all database migrations',
        handle: migrateReset,
    },
    optimize: { signature: 'optimize', description: 'Cache framework bootstrap, configuration, and metadata to increase performance', handle: optimize },
    'optimize:clear': {
        signature: 'optimize:clear',
        description: 'Remove the cached bootstrap files',
        handle: async (cmd) => {
            cmd.components.info('Clearing cached bootstrap files.');
            // As Laravel, `cache` runs cache:clear on the default store; the rest has no cached file here.
            const { Cache } = await import('@/server/laravel/cache');
            await Cache.store().flush();
            for (const part of ['config', 'cache', 'compiled', 'events', 'routes', 'views']) cmd.components.twoColumnDetail(part, 'DONE');
            return 0;
        },
    },
    'config:clear': {
        signature: 'config:clear',
        description: 'Remove the configuration cache file',
        handle: async (cmd) => {
            // The port reads config from the environment on every start; there is no cache file.
            cmd.components.info('Configuration cache cleared successfully.');
            return 0;
        },
    },
    'cache:clear': { signature: 'cache:clear {store? : The name of the store you would like to clear}', description: 'Flush the application cache', handle: cacheClear },
    'key:generate': {
        signature: 'key:generate {--show : Display the key instead of modifying files} {--force : Force the operation to run when in production}',
        description: 'Set the application key',
        handle: keyGenerate,
    },
    'storage:link': {
        signature: 'storage:link {--relative : Create the symbolic link using relative paths} {--force : Recreate existing symbolic links}',
        description: 'Create the symbolic links configured for the application',
        handle: storageLink,
    },
    'pulse:check': {
        signature: 'pulse:check {--once : Take a single snapshot}',
        description: "Take a snapshot of the current server's pulse",
        handle: async (cmd) => (await import('@/server/support/Pulse/CheckCommand')).pulseCheck(cmd, () => workerSignals.stopping),
    },
};
