/**
 * App\Support\Deploys\ContainerNames (app/Support/Deploys/ContainerNames.php): a name for
 * containers that have none people can read (Pterodactyl's UUID-named servers).
 */
import { ltrim, strval, trim } from '@/server/laravel/php';

const GENERAL_IMAGES = ['yolks', 'games', 'installers', 'images'];

const SPELLINGS: Record<string, string> = {
    mysql: 'MySQL', mariadb: 'MariaDB', postgres: 'PostgreSQL', postgresql: 'PostgreSQL',
    mongo: 'MongoDB', mongodb: 'MongoDB', redis: 'Redis', nodejs: 'Node.js', node: 'Node.js',
    python: 'Python', java: 'Java', golang: 'Go', dotnet: '.NET', bun: 'Bun', deno: 'Deno',
    php: 'PHP', nginx: 'nginx', caddy: 'Caddy',
};

/** PHP 8.2's strtolower: ASCII only. */
function lower(s: string): string {
    return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** `$service['details'][$key] ?? ''` as a string. */
function detail(service: Record<string, unknown>, key: string): string {
    const details = service.details;
    return details !== null && typeof details === 'object' ? strval((details as Record<string, unknown>)[key] ?? '') : '';
}

function unnamed(name: string, service: Record<string, unknown>): boolean {
    const mounts = detail(service, 'mounts');

    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name)
        || mounts.includes('/run/wings/')
        || mounts.includes('/var/lib/pterodactyl/');
}

export const ContainerNames = {
    found(service: Record<string, unknown>): string | null {
        const name = ltrim(strval(service.name ?? ''), '/');
        if (!strval(service.key ?? '').startsWith('docker:') || !unnamed(name, service)) return null;

        const what = ContainerNames.fromImage(detail(service, 'image'), strval(service.kind ?? ''));
        const match = /^([0-9a-f]{8})-/i.exec(name);
        const id = match ? lower(match[1]) : null;

        if (what !== null && id !== null) return `${what} · ${id}`;
        return what;
    },

    fromImage(image: string, kind = ''): string | null {
        image = trim(image).replace(/@sha256:[0-9a-f]+$/i, '');
        if (image === '' || /^sha256:/i.test(image)) return null;

        const last = image.slice(`/${image}`.lastIndexOf('/'));
        const colon = last.indexOf(':');
        const repo = colon === -1 ? last : last.slice(0, colon);
        const tag = colon === -1 ? null : last.slice(colon + 1);

        if (kind === 'game_server' && /^java/i.test(tag ?? '')) return 'Minecraft';
        const source = GENERAL_IMAGES.includes(lower(repo)) && tag !== null && tag !== 'latest' ? tag : repo;

        const words = lower(trim(source.replace(/[-_.]+/g, ' '))).split(' ');
        if (words.length === 1 && words[0] === '') return null;
        const first = words.shift()!;

        return trim(`${SPELLINGS[first] ?? first.replace(/^[a-z]/, (c) => c.toUpperCase())} ${words.join(' ')}`);
    },
};
