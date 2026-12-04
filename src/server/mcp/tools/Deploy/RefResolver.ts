/**
 * App\Mcp\Tools\Deploy\RefResolver (app/Mcp/Tools/Deploy/RefResolver.php): the commit a branch,
 * tag or commit stands for now in a public repository: GitHub through its API (with the
 * workspace's installation token when it has one), any other host through git's smart HTTP
 * ref advertisement, read with the address pinned to a public IP and capped at 8 MB.
 *
 *   await RefResolver.make().resolve('https://github.com/acme/shop.git', 'main', workspace)
 *   // { commit: 'c0ffee...', ref: 'main' }, or throws ToolError
 */
import { ConnectionException, CURLOPT_RESOLVE, Http, RequestException, type Response } from '@/server/httpClient';
import { rawurlencode } from '@/server/httpClient/php';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { ValidationException } from '@/server/laravel/validation';
import { ToolError } from '@/server/mcp/ToolError';
import type { Workspace } from '@/server/models/Workspace';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { blank, parseUrl, pregMatch } from '@/server/support/Deploys/php';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { hostResolver } from '@/server/support/Monitors/HostResolver';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import type { PhpUrlParts } from '@/server/support/Integrations/php';
import { Deploys } from './Deploys';

const MAX_BYTES = 8 * 1024 * 1024;

const MAX_REDIRECTS = 3;

export interface ResolvedRef {
    commit: string;
    ref: string | null;
}

export class RefResolver {
    static readonly KEY = 'App\\Mcp\\Tools\\Deploy\\RefResolver';

    static readonly phpClass = RefResolver.KEY;

    private token: string | null = null;

    static make(): RefResolver {
        return app.make<RefResolver>(RefResolver.KEY, () => new RefResolver());
    }

    /** The commit a ref points at now, and the ref it came from. @throws ToolError */
    async resolve(repo: string, ref: string | null, workspace: Workspace | null = null): Promise<ResolvedRef> {
        this.token = null;
        ref = ref === null ? null : ref.trim();
        if (ref === '' || ref === null) {
            ref = null;
        } else if (pregMatch(DeployRequest.COMMIT_PATTERN, ref)) {
            return { commit: ref.toLowerCase(), ref: null };
        } else if (!RefResolver.validRef(ref)) {
            throw new ToolError('Give a branch, a tag or a full 40-character commit.');
        }

        try {
            DeployRequest.assertPublicRepo(repo);
        } catch (e) {
            if (e instanceof ValidationException) throw new ToolError(Deploys.explain(e));
            throw e;
        }

        const parts = parseUrl(repo) ?? {};
        const host = String(parts.host ?? '').toLowerCase();
        const m = /^\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?\n?$/.exec(String(parts.path ?? ''));
        if (['github.com', 'www.github.com'].includes(host) && parts.port === undefined && m !== null) {
            this.token = workspace === null ? null : await GitHubApp.make().tokenFor(workspace, m[1], m[2]);

            return this.viaGitHub(m[1], m[2], ref, workspace);
        }

        return this.viaGit(parts, ref);
    }

    static validRef(ref: string): boolean {
        return (
            Buffer.byteLength(ref) <= 255 &&
            /^[A-Za-z0-9._/@+-]+\n?$/.test(ref) &&
            !ref.startsWith('/') &&
            !ref.startsWith('-') &&
            !ref.endsWith('/') &&
            !ref.endsWith('.') &&
            !ref.endsWith('.lock') &&
            !ref.includes('..') &&
            !ref.includes('//') &&
            !ref.includes('@{')
        );
    }

    private async viaGitHub(owner: string, name: string, ref: string | null, workspace: Workspace | null): Promise<ResolvedRef> {
        const shared = this.token === null && !blank(config('services.github.token'));
        if (ref === null || shared) {
            const repo = await this.github(`repos/${owner}/${name}`);
            if (repo === null || typeof repo.default_branch !== 'string' || (shared && !RepositoryDetector.isPublic(repo))) {
                throw new ToolError(await RepositoryDetector.notFound(workspace, owner));
            }
            ref ??= repo.default_branch;
        }

        const commit = await this.github(`repos/${owner}/${name}/commits/${rawurlencode(ref)}`);
        const sha = commit !== null ? (commit.sha ?? null) : null;
        if (typeof sha !== 'string' || !pregMatch(DeployRequest.COMMIT_PATTERN, sha)) {
            throw new ToolError(`Couldn’t find ${ref} in ${owner}/${name}: give a branch, a tag or a commit that exists there (and check ServerOS can read the repository).`);
        }

        return { commit: sha.toLowerCase(), ref };
    }

    private async github(path: string): Promise<Record<string, unknown> | null> {
        const token = this.token ?? config('services.github.token');

        let response: Response;
        try {
            let request = Http.timeout(8).withHeaders({ Accept: 'application/vnd.github+json', 'User-Agent': 'ServerOS' });
            if (typeof token === 'string' && token !== '') request = request.withToken(token);
            response = await request.get(`https://api.github.com/${path}`);
        } catch (e) {
            if (e instanceof ConnectionException) throw new ToolError('Couldn’t reach GitHub. Try again in a moment.');
            throw e;
        }

        if (response.status() === 403 || response.status() === 429) {
            throw new ToolError('GitHub is rate limiting us. Try again in a few minutes, or give the full 40-character commit instead of a branch.');
        }

        const data = response.successful() ? response.json() : null;

        return data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    }

    private async viaGit(parts: PhpUrlParts, ref: string | null): Promise<ResolvedRef> {
        let url = `https://${parts.host}${parts.port !== undefined ? `:${parts.port}` : ''}${String(parts.path ?? '').replace(/\/+$/, '')}/info/refs?service=git-upload-pack`;

        let response = await this.fetch(url);
        for (let hop = 0; response.redirect() && hop < MAX_REDIRECTS; hop++) {
            url = this.follow(url, response.header('Location'));
            response = await this.fetch(url);
        }

        if ([401, 403, 404].includes(response.status())) {
            throw new ToolError('That repository doesn’t exist, or it’s private. Only public repositories can be deployed.');
        }
        const body = response.bytes();
        if (!response.successful() || body.length > MAX_BYTES || !body.subarray(0, 64).toString('latin1').includes('# service=git-upload-pack')) {
            throw new ToolError('That address didn’t answer like a Git repository. Check it, or give the full 40-character commit instead of a branch.');
        }

        const [refs, head] = RefResolver.advertisement(body.toString('latin1'));

        if (ref === null) {
            const sha = refs.HEAD ?? (head !== null ? (refs[head] ?? null) : null);
            if (sha === null || sha === undefined) throw new ToolError('That repository has no commits to deploy yet.');

            return { commit: sha, ref: head !== null ? head.replace(/^refs\/(heads|tags)\//, '') : 'HEAD' };
        }

        const candidates = [...(ref.startsWith('refs/') || ref === 'HEAD' ? [ref] : []), `refs/heads/${ref}`, `refs/tags/${ref}^{}`, `refs/tags/${ref}`];
        for (const name of candidates) {
            if (refs[name] !== undefined) return { commit: refs[name], ref };
        }

        throw new ToolError(
            /^[0-9a-f]{4,39}$/i.test(ref)
                ? 'Give the full 40-character commit: short ones only work for GitHub repositories.'
                : `Couldn’t find ${ref} in that repository: give a branch, a tag or a full 40-character commit.`,
        );
    }

    private async fetch(url: string): Promise<Response> {
        const parts = parseUrl(url);
        const host = parts?.host ?? null;
        if (typeof host !== 'string' || parts?.scheme !== 'https' || parts.user !== undefined || parts.pass !== undefined) {
            throw new ToolError('Only public HTTPS repositories can be deployed.');
        }

        const addresses = await hostResolver().resolve(host);
        if (addresses.length === 0) {
            throw new ToolError(`Couldn’t reach ${host}, or it points into a private network. Only public repositories can be deployed.`);
        }
        const ip = addresses[0].includes(':') ? `[${addresses[0]}]` : addresses[0];
        const port = parts.port ?? 443;

        let tooBig = false;
        try {
            return await Http.timeout(10)
                .withHeaders({ 'User-Agent': 'git/2.0 (ServerOS)', Accept: 'application/x-git-upload-pack-advertisement' })
                .withOptions({
                    allow_redirects: false,
                    curl: { [CURLOPT_RESOLVE]: [`${host}:${port}:${ip}`] },
                    // The cap is kept as it downloads.
                    progress: (total: number, downloaded: number): void => {
                        if (total > MAX_BYTES || downloaded > MAX_BYTES) {
                            tooBig = true;
                            throw new Error('Too large');
                        }
                    },
                })
                .get(url);
        } catch (e) {
            // An error status cut off by the cap comes back as a RequestException.
            if (e instanceof ConnectionException || e instanceof RequestException || tooBig) {
                throw new ToolError(
                    tooBig
                        ? 'That repository has too many branches and tags to look through. Give the full 40-character commit instead of a branch.'
                        : `Couldn’t reach ${host}. Check the repository address, or try again in a moment.`,
                );
            }
            throw e;
        }
    }

    private follow(from: string, location: string): string {
        if (location.startsWith('https://')) return location;
        const parts = parseUrl(from) ?? {};
        if (location.startsWith('/') && !location.startsWith('//') && parts.host !== undefined) {
            return `https://${parts.host}${parts.port !== undefined ? `:${parts.port}` : ''}${location}`;
        }

        throw new ToolError('That repository redirects somewhere ServerOS won’t follow. Use its final https:// address.');
    }

    /** The refs a git-upload-pack advertisement lists, and the branch HEAD points at. */
    static advertisement(body: string): [Record<string, string>, string | null] {
        const refs: Record<string, string> = {};
        let head: string | null = null;
        let offset = 0;
        const length = body.length;

        while (offset + 4 <= length) {
            const sizeHex = body.slice(offset, offset + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(sizeHex)) break;
            const size = parseInt(sizeHex, 16);
            if (size === 0) {
                offset += 4;
                continue;
            }
            if (size < 4 || offset + size > length) break;

            const line = body.slice(offset + 4, offset + size).replace(/\n+$/, '');
            offset += size;

            const nul = line.indexOf('\0');
            const entry = nul === -1 ? line : line.slice(0, nul);
            const capabilities = nul === -1 ? null : line.slice(nul + 1);
            const m = /^([0-9a-f]{40}) (\S+)\n?$/.exec(entry);
            if (m !== null && m[1] !== '0'.repeat(40)) refs[m[2]] = m[1];
            if (capabilities !== null) {
                const symref = /(?:^|\s)symref=HEAD:(\S+)/.exec(capabilities);
                if (symref !== null) head = symref[1];
            }
        }

        return [refs, head];
    }
}
