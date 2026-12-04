/**
 * App\Support\TeamPush (app/Support/TeamPush.php): a push to the team's ntfy topic
 * (new sign-ups and the like), sent after the database transaction commits. Nothing
 * is sent while services.ntfy.topic is blank.
 */
import { route, hasRoute } from '@/server/http/router';
import { config } from '@/server/laravel/config';
import { blank } from '@/server/laravel/validation/support';
import { SendNtfy } from '@/server/jobs/SendNtfy';

export const TeamPush = {
    async send(title: string, message: string, url: string | null = null, tag = 'bell'): Promise<void> {
        if (blank(config('services.ntfy.topic'))) return;

        await SendNtfy.dispatch(title, message, url, tag).afterCommit();
    },

    admin(name: string): string | null {
        return hasRoute(name) ? route(name) : null;
    },
};
