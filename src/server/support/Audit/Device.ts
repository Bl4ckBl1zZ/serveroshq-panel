/**
 * App\Support\Audit\Device (app/Support/Audit/Device.php): a short "Chrome on
 * macOS" label from a user agent.
 */
import { __ } from '@/server/laravel/translator';

export const Device = {
    label(agent: string | null): string | null {
        if (agent === null || agent === '') return null;
        const has = (s: string) => agent.includes(s);
        let browser: string | null = null;
        if (has('Edg/') || has('EdgiOS/')) browser = 'Edge';
        else if (has('OPR/')) browser = 'Opera';
        else if (has('Firefox/') || has('FxiOS/')) browser = 'Firefox';
        else if (has('Chrome/') || has('CriOS/')) browser = 'Chrome';
        else if (has('Safari/')) browser = 'Safari';
        let os: string | null = null;
        if (has('iPhone') || has('iPad')) os = 'iOS';
        else if (has('Android')) os = 'Android';
        else if (has('CrOS')) os = 'ChromeOS';
        else if (has('Mac OS X') || has('Macintosh')) os = 'macOS';
        else if (has('Windows')) os = 'Windows';
        else if (has('Linux')) os = 'Linux';

        if (browser === null || os === null) return browser ?? os;
        return __(':browser on :os', { browser, os });
    },
};
