/**
 * InteractsWithTime: $this->travel(5)->minutes(), travelTo(), travelBack(), freezeTime().
 *
 *   travel(5).minutes();  travel(-1).days();  travelTo('2026-12-03 10:00:00');
 */
import { travel as travelMs, travelTo, travelBack, freezeTime, now } from '@/server/laravel/clock';

export { travelTo, travelBack, freezeTime, now };

export function travel(amount: number) {
    const by = (ms: number) => travelMs(amount * ms);
    return {
        milliseconds: () => by(1),
        millisecond: () => by(1),
        seconds: () => by(1000),
        second: () => by(1000),
        minutes: () => by(60_000),
        minute: () => by(60_000),
        hours: () => by(3_600_000),
        hour: () => by(3_600_000),
        days: () => by(86_400_000),
        day: () => by(86_400_000),
        weeks: () => by(7 * 86_400_000),
        week: () => by(7 * 86_400_000),
        months: () => travelTo(now().addMonths(amount)),
        month: () => travelTo(now().addMonths(amount)),
        years: () => travelTo(now().addYears(amount)),
        year: () => travelTo(now().addYears(amount)),
    };
}
