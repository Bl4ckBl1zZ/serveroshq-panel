/** App\Support\Stats\Visits: one row per workspace, person and day they used it (panel, api or mcp). */
import { db, driver } from '@/server/db';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';

export const Visits = {
    async record(workspaceId: number, userId: number, source = 'panel'): Promise<void> {
        const day = now().toDateString();
        try {
            if (!(await Cache.add(`visit:${workspaceId}:${userId}:${day}`, true, now().endOfDay()))) return;

            // DB::table('workspace_visits')->insertOrIgnore([...])
            const q = db().insertInto('workspace_visits').values({ workspace_id: workspaceId, user_id: userId, day, source });
            await (driver() === 'pgsql' ? q.onConflict((oc) => oc.doNothing()) : q.ignore()).execute();
        } catch (e) {
            report(e);
        }
    },
};
