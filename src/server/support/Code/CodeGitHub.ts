/**
 * App\Support\Code\CodeGitHub (app/Support/Code/CodeGitHub.php): reads the code repository's
 * open pull requests through the workspace's GitHub App: the ones that change ServerOS's files,
 * what they change, who reviewed them and their checks when GitHub shares them. Every answer is
 * kept for a minute, and a failed one for a few seconds.
 */
import { createHash } from 'node:crypto';
import { ConnectionException, type PendingRequest } from '@/server/httpClient';
import { rawurlencode } from '@/server/httpClient/php';
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import type { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { CodeRepository, type Repository } from './CodeRepository';

export interface PullFile {
    path: string;
    relative: string;
    previous: string | null;
    status: string;
    additions: number;
    deletions: number;
    patch: string | null;
}

export interface Pull {
    number: number;
    title: string;
    url: string;
    author: string | null;
    draft: boolean;
    from: string;
    to: string;
    sha: string;
    updated: string | null;
    files: PullFile[];
}

export interface Review {
    author: string;
    state: string;
    at: string | null;
}

export interface Check {
    name: string;
    state: string;
    url: string | null;
}

export interface Details {
    reviews: Review[] | null;
    checks: Check[] | null;
    contents: Record<string, string | null>;
}

type Bag = Record<string, unknown>;

const SECONDS = 60;
const FAILED_SECONDS = 15;
const MAX_PULLS = 20;
const MAX_FILES = 30;

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const dig = (value: unknown, ...path: string[]): unknown => path.reduce<unknown>((at, k) => (isRecord(at) ? at[k] : undefined), value);
const int = (value: unknown): number => Math.trunc(Number(value ?? 0)) || 0;

export class CodeGitHub {
    static readonly KEY = 'App\\Support\\Code\\CodeGitHub';

    static make(): CodeGitHub {
        return app.make<CodeGitHub>(CodeGitHub.KEY, () => new CodeGitHub());
    }

    private get github(): GitHubApp {
        return GitHubApp.make();
    }

    async pullRequests(workspace: Workspace, repository: Repository): Promise<{ pulls: Pull[]; error: string | null }> {
        const key = CodeGitHub.key(workspace, repository, 'pulls');
        const cached = await Cache.get(key);
        if (isRecord(cached) && Array.isArray(cached.pulls) && 'error' in cached) return cached as unknown as { pulls: Pull[]; error: string | null };

        let answer: { pulls: Pull[]; error: string | null };
        try {
            const client = await this.client(workspace, repository);
            const pulls: Pull[] = [];
            for (const pull of list(await this.get(client, repository, '/pulls', { state: 'open', sort: 'updated', direction: 'desc', per_page: MAX_PULLS }))) {
                if (!isRecord(pull) || !Number.isInteger(pull.number) || typeof dig(pull, 'head', 'sha') !== 'string') continue;
                const number = pull.number as number;
                const files = await this.files(client, repository, number);
                if (files.length === 0) continue;
                pulls.push({
                    number,
                    title: String(pull.title ?? ''),
                    url: str(pull.html_url) ?? `${repository.url}/pull/${number}`,
                    author: str(dig(pull, 'user', 'login')),
                    draft: pull.draft === true,
                    from: String(dig(pull, 'head', 'ref') ?? ''),
                    to: String(dig(pull, 'base', 'ref') ?? ''),
                    sha: dig(pull, 'head', 'sha') as string,
                    updated: str(pull.updated_at),
                    files,
                });
            }
            answer = { pulls, error: null };
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            answer = { pulls: [], error: e.message };
        }
        await Cache.put(key, answer as unknown as Bag, answer.error === null ? SECONDS : FAILED_SECONDS);

        return answer;
    }

    /** Reviews, checks and the pull request's version of each file it changes. */
    async details(workspace: Workspace, repository: Repository, pull: Pull): Promise<Details> {
        const key = CodeGitHub.key(workspace, repository, `pull:${pull.number}:${pull.sha}`);
        const cached = await Cache.get(key);
        if (isRecord(cached) && 'reviews' in cached && 'checks' in cached && isRecord(cached.contents)) return cached as unknown as Details;

        let client: () => PendingRequest;
        try {
            client = await this.client(workspace, repository);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            return { reviews: null, checks: null, contents: {} };
        }
        const details: Details = {
            reviews: await this.reviews(client, repository, pull.number),
            checks: await this.checks(client, repository, pull.sha),
            contents: {},
        };
        for (const file of pull.files.slice(0, MAX_FILES)) {
            if (file.status !== 'removed') details.contents[file.path] = await this.content(client, repository, file.path, pull.sha);
        }
        await Cache.put(key, details as unknown as Bag, SECONDS);

        return details;
    }

    static async forget(workspace: Workspace, repository: Repository): Promise<void> {
        await Cache.forget(CodeGitHub.key(workspace, repository, 'pulls'));
    }

    private async files(client: () => PendingRequest, repository: Repository, number: number): Promise<PullFile[]> {
        const files: PullFile[] = [];
        for (const file of list(await this.get(client, repository, `/pulls/${number}/files`, { per_page: 100 }))) {
            if (!isRecord(file) || typeof file.filename !== 'string') continue;
            const relative = CodeRepository.relative(repository.folder, file.filename);
            const previous = typeof file.previous_filename === 'string' ? CodeRepository.relative(repository.folder, file.previous_filename) : null;
            if (relative === null && previous === null) continue;
            files.push({
                path: file.filename,
                relative: (relative ?? previous)!,
                previous,
                status: relative === null ? 'removed' : String(file.status ?? 'modified'),
                additions: int(file.additions),
                deletions: int(file.deletions),
                patch: typeof file.patch === 'string' ? Array.from(file.patch).slice(0, 60_000).join('') : null,
            });
        }

        return files;
    }

    /** The newest review from each person, approvals and change requests first: a comment after an approval doesn't take it back. */
    private async reviews(client: () => PendingRequest, repository: Repository, number: number): Promise<Review[] | null> {
        let reviews: unknown;
        try {
            reviews = await this.get(client, repository, `/pulls/${number}/reviews`, { per_page: 100 });
        } catch (e) {
            if (e instanceof RuntimeException) return null;
            throw e;
        }
        const states: Record<string, string> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes_requested', COMMENTED: 'commented', DISMISSED: 'dismissed' };
        const latest = new Map<string, Review>();
        for (const review of list(reviews)) {
            if (!isRecord(review)) continue;
            const author = str(dig(review, 'user', 'login'));
            const state = typeof review.state === 'string' ? (states[review.state] ?? null) : null;
            if (author === null || state === null) continue;
            const decided = ['approved', 'changes_requested'].includes(latest.get(author)?.state ?? '');
            if (state !== 'commented' || !decided) latest.set(author, { author, state, at: str(review.submitted_at) });
        }

        return [...latest.values()].filter((review) => review.state !== 'dismissed');
    }

    /** Check runs on the pull request's commit. ServerOS's GitHub App doesn't ask to read checks, so GitHub usually turns this down: that's null. */
    private async checks(client: () => PendingRequest, repository: Repository, sha: string): Promise<Check[] | null> {
        let answer: unknown;
        try {
            answer = await this.get(client, repository, `/commits/${sha}/check-runs`, { per_page: 50 });
        } catch (e) {
            if (e instanceof RuntimeException) return null;
            throw e;
        }
        const runs = dig(answer, 'check_runs');
        if (runs === null || typeof runs !== 'object') return null;
        const checks: Check[] = [];
        for (const run of list(runs)) {
            if (!isRecord(run) || typeof run.name !== 'string') continue;
            let state: string;
            if (run.status !== 'completed') state = 'pending';
            else if (run.conclusion === 'success') state = 'success';
            else if (['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'].includes(String(run.conclusion))) state = 'failure';
            else state = 'neutral';
            checks.push({ name: run.name, state, url: str(run.html_url) });
        }

        return checks;
    }

    private async content(client: () => PendingRequest, repository: Repository, path: string, sha: string): Promise<string | null> {
        let file: unknown;
        try {
            file = await this.get(client, repository, '/contents/' + path.split('/').map(rawurlencode).join('/'), { ref: sha });
        } catch (e) {
            if (e instanceof RuntimeException) return null;
            throw e;
        }
        const content = dig(file, 'content');
        if (typeof content !== 'string' || (dig(file, 'encoding') ?? 'base64') !== 'base64') return null;
        const stripped = content.replace(/[\n\r]/g, '');
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(stripped.replace(/\s/g, ''))) return null;

        return Buffer.from(stripped, 'base64').toString('utf8');
    }

    private async client(workspace: Workspace, repository: Repository): Promise<() => PendingRequest> {
        const token = await this.github.reviewTokenFor(workspace, repository.owner, repository.name);
        if (token === null) {
            throw new RuntimeException(__('ServerOS’s GitHub App can’t read :repo. Check what it can reach in Settings › GitHub.', { repo: repository.repo }));
        }

        return () => this.github.rest(token).connectTimeout(3);
    }

    private async get(client: () => PendingRequest, repository: Repository, path: string, query: Bag = {}): Promise<unknown> {
        let response;
        try {
            response = await client().get(`https://api.github.com/repos/${rawurlencode(repository.owner)}/${rawurlencode(repository.name)}${path}`, query);
        } catch (e) {
            if (e instanceof ConnectionException) throw new RuntimeException(__('GitHub didn’t answer. Try again in a minute.'));
            throw e;
        }
        const json = response.json();
        if (!response.successful() || json === null || typeof json !== 'object') {
            throw new RuntimeException(GitHubApp.failure(response, repository.repo));
        }

        return json;
    }

    private static key(workspace: Workspace, repository: Repository, what: string): string {
        return `code:github:${workspace.id}:${createHash('sha1').update(`${repository.repo.toLowerCase()}|${repository.folder}`).digest('hex')}:${what}`;
    }
}
