/**
 * The long-running background process (`npm run worker`): the queue worker and the
 * scheduler in one process, as the self-hosted entrypoint runs
 * `php artisan queue:work --sleep=1 --tries=3 --max-time=3600` next to `schedule:work`.
 *
 *   - queue: the database connection's `default` queue (QUEUE_CONNECTION, if it isn't
 *     database, is still what the worker pops from; sync/fake make no sense here).
 *     --max-time=3600 ends a worker loop after an hour; this process then starts a
 *     fresh loop (a supervisor restart in PHP).
 *   - scheduler: ticks every second, so everyThirtySeconds entries run on time.
 *   - a job past its timeout: stop and exit 1, so the supervisor starts a clean process.
 *   - SIGTERM / SIGINT: stop taking jobs and ticks, let the current job finish, exit.
 *     A second signal exits at once.
 *
 * `--only=queue` or `--only=scheduler` runs one of the two, as the self-hosted image's
 * queue and scheduler containers do (npm run worker -- --only=queue). A scheduler on its
 * own still stops on queue:restart, so both pick up what the web installer saved.
 */
import { loadEnvFiles } from '@/server/laravel/env';
import { workerParts } from './parts';

async function main(): Promise<void> {
    const parts = workerParts(process.argv.slice(2));
    loadEnvFiles();
    const { connect } = await import('@/server/db');
    await connect();
    await import('@/server/models');
    await import('@/server/events');
    await import('@/server/queue/registries');
    // The panel's own providers that register into the Extensions (src/server/providers).
    await import('@/server/providers');
    await import('@/server/packages');
    // Make the Extensions now, so the packages' boot callbacks run before config, commands or the schedule are read.
    (await import('@/server/support/Extensions/Extensions')).extensions();
    // Laravel Pulse's queue, cache and query recorders (nothing when PULSE_ENABLED is off).
    await (await import('@/server/support/Pulse/boot')).bootPulse();
    const { Worker } = await import('@/server/queue/Worker');
    const { Queue } = await import('@/server/queue/QueueManager');
    const { workerSignals } = await import('@/server/console/framework');
    const { buildSchedule, ScheduleRunner } = await import('@/server/console/schedule');
    const { config } = await import('@/server/laravel/config');
    const { Log, report } = await import('@/server/log');
    await (await import('@/server/support/Sentry/SentryReporter')).startSentry();

    const onSignal = (signal: string) => {
        if (workerSignals.stopping) process.exit(130);
        workerSignals.stopping = true;
        Log.info(`Worker: ${signal}, finishing the current job and stopping.`);
    };
    process.on('SIGTERM', () => onSignal('SIGTERM'));
    process.on('SIGINT', () => onSignal('SIGINT'));

    const connection = Queue.realManager().getDefaultDriver() === 'sync' ? 'database' : Queue.realManager().getDefaultDriver();
    const queue = String(config(`queue.connections.${connection}.queue`, 'default') ?? 'default');

    let exitCode = 0;
    const queueLoop = (async () => {
        if (!parts.includes('queue')) {
            // Only the scheduler: still stop on queue:restart, as the queue loop would.
            const { lastQueueRestart } = await import('@/server/queue/Worker');
            const started = await lastQueueRestart();
            while (!workerSignals.stopping) {
                await new Promise((r) => setTimeout(r, 3000));
                if (!workerSignals.stopping && (await lastQueueRestart()) !== started) {
                    Log.info('Worker: queue:restart received, stopping so the process starts again.');
                    workerSignals.stopping = true;
                }
            }
            return;
        }
        const worker = new Worker();
        while (!workerSignals.stopping) {
            try {
                const exit = await worker.daemon(connection, queue, { sleep: 1, maxTries: 3, maxTime: 3600 }, () => workerSignals.stopping);
                if (exit === 'restart') {
                    // queue:restart (the web installer sends it after saving settings): stop the
                    // whole process, scheduler too, so it starts again with the new settings.
                    Log.info('Worker: queue:restart received, stopping so the process starts again.');
                    workerSignals.stopping = true;
                } else if (exit === 'timeout') {
                    // A job ran past its timeout and may still be running: stop the process with
                    // an error so the supervisor starts a clean one (PHP's worker kills itself).
                    Log.warning('Worker: a job timed out, stopping so the process starts again.');
                    exitCode = 1;
                    workerSignals.stopping = true;
                }
            } catch (e) {
                report(e);
                await new Promise((r) => setTimeout(r, 1000));
            }
        }
    })();

    const schedulerLoop = (async () => {
        if (!parts.includes('scheduler')) return;
        const runner = new ScheduleRunner(await buildSchedule());
        const pending = new Set<Promise<unknown>>();
        while (!workerSignals.stopping) {
            const tick = runner.tick().catch((e: unknown) => report(e));
            pending.add(tick);
            void tick.finally(() => pending.delete(tick));
            await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000) + 5));
        }
        await Promise.allSettled([...pending]);
    })();

    const running = [parts.includes('queue') ? `queue [${connection}:${queue}]` : 'queue off', parts.includes('scheduler') ? 'scheduler on' : 'scheduler off'];
    process.stdout.write(`Worker started: ${running.join(', ')}.\n`);
    await Promise.all([queueLoop, schedulerLoop]);
    process.exit(exitCode);
}

main().catch((e: unknown) => {
    process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    process.exit(1);
});
