/**
 * App\Mcp\Install\PanelReleases: the panel's releases on GitHub, for the install MCP:
 * which version to install, and where its install script is.
 */
import { Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { Str } from '@/server/laravel/str';
import { trim } from '@/server/laravel/php';

export interface PanelRelease {
    version: string;
    tag: string;
    published_at: string | null;
    url: string;
    notes: string;
}

export class PanelReleases {
    static readonly REPO = 'serveroshq/panel';
    static readonly PAGE = `https://github.com/${PanelReleases.REPO}/releases`;

    /** The script from main, like the self-hosting docs: it stays able to install every published image, and --version pins the one to run. */
    static readonly SCRIPT = 'https://raw.githubusercontent.com/serveroshq/panel/main/docker/self-hosted/install.sh';

    static readonly IMAGE = 'ghcr.io/serveroshq/panel';

    async latest(): Promise<PanelRelease | null> {
        const release = await Cache.remember<PanelRelease | false>('install-mcp:latest-release', 600, async () => {
            let response;
            try {
                response = await Http.timeout(5)
                    .acceptJson()
                    .withHeaders({ 'User-Agent': 'ServerOS install MCP' })
                    .get(`https://api.github.com/repos/${PanelReleases.REPO}/releases/latest`);
            } catch {
                return false;
            }

            const tag: unknown = response.json('tag_name');
            const m = typeof tag === 'string' ? /^v?(\d+\.\d+\.\d+(?:\.\d+)?)$/.exec(tag) : null;
            if (!response.successful() || typeof tag !== 'string' || m === null) return false;

            const published: unknown = response.json('published_at');
            const url: unknown = response.json('html_url');
            const notes: unknown = response.json('body');

            return {
                version: m[1],
                tag,
                published_at: typeof published === 'string' ? published : null,
                url: typeof url === 'string' ? url : `${PanelReleases.PAGE}/tag/${tag}`,
                notes: typeof notes === 'string' ? Str.limit(trim(notes), 1500) : '',
            };
        });

        return release === false || release === null ? null : release;
    }
}
