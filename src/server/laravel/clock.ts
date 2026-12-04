/**
 * The one clock. Everything time-dependent (timestamps, cache TTLs, rate
 * limiter, signed URL expiry, queue availability, scheduler) reads `now()` /
 * `nowMs()` from here so tests can `travelTo()` like Laravel's `$this->travelTo()`.
 */
import { Carbon } from './carbon';
import { clockState, nowMs } from './clockState';

export { nowMs };

/** Laravel `now()`: a Carbon (UTC). */
export function now(): Carbon {
    return new Carbon(nowMs());
}

/** Unix seconds (`time()` / `now()->getTimestamp()`). */
export function time(): number {
    return Math.floor(nowMs() / 1000);
}

/** Freeze the clock at a moment (Laravel `travelTo`, `Carbon::setTestNow`). */
export function travelTo(at: Date | string | number): void {
    clockState.frozenMs = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : Carbon.parse(at).getTime();
}

/** Move the clock by `ms` and freeze it there (Laravel `$this->travel(5)->minutes()`). */
export function travel(ms: number): void {
    clockState.frozenMs = nowMs() + ms;
}

/** Freeze at the current instant (Laravel `freezeTime`). */
export function freezeTime(): Carbon {
    clockState.frozenMs = nowMs();
    return now();
}

/** Back to the real clock (Laravel `travelBack`). */
export function travelBack(): void {
    clockState.frozenMs = null;
}

export function isTimeFrozen(): boolean {
    return clockState.frozenMs !== null;
}
