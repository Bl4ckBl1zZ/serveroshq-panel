/**
 * Laravel\Pulse\Commands\CheckCommand (`pulse:check`): every second, send the beat the Servers
 * recorder listens to and store what was recorded. `--once` takes one snapshot.
 *
 * Nothing schedules it (the original doesn't either): run it next to the worker on each server
 * whose CPU, memory and disks the Servers card should show.
 */
import type { CommandContext } from '@/server/console/Command';
import { Cache } from '@/server/laravel/cache';
import { config } from '@/server/laravel/config';
import { nowMs } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { bootPulse } from './boot';
import { Pulse } from './Pulse';

export const PULSE_CHECK_SIGNATURE = 'pulse:check {--once : Take a single snapshot}';

export async function pulseCheck(cmd: CommandContext, shouldStop: () => boolean = () => false): Promise<number> {
    await bootPulse();
    const isVapor = Boolean(process.env.VAPOR_SSM_PATH);
    const instance = isVapor ? 'vapor' : Str.random();
    const store = Cache.store(String(config('pulse.cache', 'array') ?? 'array'));
    const lastRestart = await store.get('laravel:pulse:restart');
    for (;;) {
        if (lastRestart !== (await store.get('laravel:pulse:restart'))) return 0;
        const now = nowMs();
        await Pulse.beat({ time: Math.floor(now / 1000), instance });
        await Pulse.ingest();
        if (isVapor || cmd.option('once') === true || shouldStop()) return 0;
        const wait = now + 1000 - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
}
