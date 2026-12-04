/**
 * App\Support\Integrations\Slack\SlackSignature: Slack signs every request it sends
 * ("Verifying requests from Slack"): v0=HMAC-SHA256 of "v0:{timestamp}:{raw body}" with
 * the app's signing secret. A request older than five minutes is turned away, so a
 * copied one can't be sent again later.
 */
import type { Request } from '@/server/http/Request';
import { now } from '@/server/laravel/clock';
import { hashHmac } from '@/server/laravel/hmac';
import { hashEquals } from '../php';

export class SlackSignature {
    static readonly WINDOW = 300;

    static valid(request: Request, secret: string): boolean {
        const timestamp = String(request.header('X-Slack-Request-Timestamp', '') ?? '');
        const signature = String(request.header('X-Slack-Signature', '') ?? '');
        if (secret === '' || !/^\d{1,12}$/.test(timestamp) || !signature.startsWith('v0=')) return false;
        if (Math.abs(now().getTimestamp() - Number(timestamp)) > SlackSignature.WINDOW) return false;

        return hashEquals(SlackSignature.sign(secret, timestamp, request.getContent()), signature);
    }

    static sign(secret: string, timestamp: string, body: string): string {
        return 'v0=' + hashHmac('sha256', `v0:${timestamp}:${body}`, secret);
    }
}
