/**
 * App\Support\Workflows\WorkflowSchedule (app/Support/Workflows/WorkflowSchedule.php): when a
 * scheduled workflow runs next.
 */
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { toInt, toStr } from '@/server/support/Ai/php';

export class WorkflowSchedule {
    static next(rules: Record<string, unknown>, after: Carbon | null = null): Carbon | null {
        const base = new Carbon((after ?? now()).getTime()).startOfMinute();
        const [hour, minute] = WorkflowSchedule.time(toStr(rules.at ?? '03:00'));

        switch (rules.every ?? null) {
            case 'hour': {
                const at = base.setTimeOfDay(base.hour, minute, 0);
                return at.gt(base) ? at : at.addHour();
            }
            case 'day': {
                const at = base.setTimeOfDay(hour, minute, 0);
                return at.gt(base) ? at : at.addDays(1);
            }
            case 'week': {
                const weekday = Math.max(1, Math.min(7, toInt(rules.weekday ?? 1)));
                const at = base.setTimeOfDay(hour, minute, 0).addDays((weekday - base.dayOfWeekIso + 7) % 7);
                return at.gt(base) ? at : at.addWeek();
            }
            default:
                return null;
        }
    }

    private static time(at: string): [number, number] {
        const m = /^(\d{1,2}):(\d{2})$/.exec(at);
        if (m === null) return [3, 0];

        return [Math.min(23, Number(m[1])), Math.min(59, Number(m[2]))];
    }
}
