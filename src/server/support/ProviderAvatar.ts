/**
 * App\Support\ProviderAvatar (app/Support/ProviderAvatar.php): a Google or GitHub
 * picture becomes the profile picture of someone who has none. Only those hosts are
 * fetched (no redirects), images only, up to 5 MB; any failure is ignored.
 *
 *   await ProviderAvatar.apply(user, account.getAvatar());
 */
import { Http } from '@/server/httpClient';
import { Str } from '@/server/laravel/str';
import { User } from '@/server/models/User';
import { Storage } from '@/server/storage';

const HOSTS = ['googleusercontent.com', 'githubusercontent.com'];
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const MAX_BYTES = 5 * 1024 * 1024;

function allowed(url: string | null): url is string {
    if (url === null || !url.startsWith('https://')) return false;
    let host: string;
    try {
        host = new URL(url).hostname.toLowerCase();
    } catch {
        return false;
    }
    return HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

function larger(url: string): string {
    if (url.includes('googleusercontent.com')) return url.replace(/=s\d+(-c)?$/, '=s256-c');
    return url + (url.includes('?') ? '&' : '?') + 's=256';
}

export const ProviderAvatar = {
    phpClass: 'App\\Support\\ProviderAvatar',

    async apply(user: User, url: string | null): Promise<void> {
        if (user.avatar_path != null || !allowed(url)) return;

        let response;
        try {
            response = await Http.timeout(5).withoutRedirecting().get(larger(url));
        } catch {
            return;
        }

        const type = Str.before(String(response.header('Content-Type') ?? ''), ';').trim().toLowerCase();
        const body = response.bytes();
        if (!response.successful() || !(type in TYPES) || body.length === 0 || body.length > MAX_BYTES) return;

        const path = `avatars/${Str.random(40)}.${TYPES[type]}`;
        await Storage.disk('public').put(path, body);

        const updated = await User.query().whereKey(user.id).whereNull('avatar_path').update({ avatar_path: path });
        if (updated === 0) {
            await Storage.disk('public').delete(path);
            return;
        }
        user.avatar_path = path;
    },
};
