/**
 * App\Support\Deploys\GitRemote (app/Support/Deploys/GitRemote.php): repository addresses a
 * deploy can fetch from: an HTTPS one, or an SSH one on any git host, fetched with the app's
 * deploy key on the machine.
 */
import { rtrim, trim } from '@/server/laravel/php';
import { pcre, pregMatch } from '@/server/laravel/validation';
import { parseUrl } from '@/server/support/Integrations/php';

// RepositoryDetector::BASE_DIR_PATTERN (kept here too, so this module has no import cycle).
const BASE_DIR_PATTERN = '#^(?!.*(?:^|/)\\.{1,2}(?:/|$))[A-Za-z0-9._@+-]+(?:/[A-Za-z0-9._@+-]+){0,15}$#';

export class GitRemote {
    static readonly phpClass = 'App\\Support\\Deploys\\GitRemote';

    // git@host:path.git or ssh://git@host[:port]/path.git; never an option or a local path.
    static readonly SSH_PATTERN =
        '#^(?:[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}:(?!/)|ssh://[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}(?::\\d{1,5})?/)[A-Za-z0-9._~-]+(?:/[A-Za-z0-9._~-]+){0,10}$#';

    // A branch or tag: no leading dash, dot or slash, no "..", like the daemon checks.
    static readonly REF_PATTERN = '#^(?![-./])(?!.*\\.\\.)(?!.*//)(?!.*[./]$)(?!.*\\.lock$)[A-Za-z0-9._/-]{1,200}$#';

    static isSsh(repo: unknown): repo is string {
        return typeof repo === 'string' && Buffer.byteLength(repo) <= 500 && pregMatch(GitRemote.SSH_PATTERN, repo) && !repo.includes('..');
    }

    /** A short name for the repository, like acme/shop, for labels. */
    static label(repo: string): string {
        const path = GitRemote.isSsh(repo) ? repo.replace(/^(?:ssh:\/\/)?[^@]+@[^:/]+(?::\d+)?[:/]/, '') : (parseUrl(repo)?.path ?? repo);

        return trim(path, '/').replace(/\.git$/, '');
    }

    /**
     * A clone address from a pasted link, with the branch and folder a GitLab
     * (/-/tree/<ref>/<folder>), Gitea or Forgejo (/src/branch/<ref>/…) or Bitbucket
     * (/src/<ref>/…) link points at.
     */
    static link(url: string): [string, string | null, string | null] {
        if (GitRemote.isSsh(url)) return [url, null, null];
        url = rtrim(url, '/');
        for (const pattern of [
            '#^(https://[^?\\#]+?)/-/tree/([^/?\\#]+)(?:/([^?\\#]+))?$#',
            '#^(https://[^?\\#]+?)/src/branch/([^/?\\#]+)(?:/([^?\\#]+))?$#',
            '#^(https://bitbucket\\.org/[^/]+/[^/]+)/src/([^/?\\#]+)(?:/([^?\\#]+))?$#',
        ]) {
            const m = pcre(pattern).exec(url);
            if (m !== null) {
                const folder = m[3] !== undefined && pregMatch(BASE_DIR_PATTERN, m[3]) ? m[3] : null;

                return [m[1], rawurldecode(m[2]), folder];
            }
        }

        return [url.replace(/[?#][\s\S]*$/, ''), null, null];
    }
}

/** PHP rawurldecode: %XX sequences only, invalid ones kept. */
function rawurldecode(value: string): string {
    const bytes: number[] = [];
    const raw = Buffer.from(value, 'utf8');
    for (let i = 0; i < raw.length; i++) {
        if (raw[i] === 0x25 && i + 2 < raw.length && /^[0-9a-fA-F]{2}$/.test(String.fromCharCode(raw[i + 1], raw[i + 2]))) {
            bytes.push(parseInt(String.fromCharCode(raw[i + 1], raw[i + 2]), 16));
            i += 2;
        } else {
            bytes.push(raw[i]);
        }
    }
    return Buffer.from(bytes).toString('utf8');
}
