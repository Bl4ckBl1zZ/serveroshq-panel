/**
 * App\Support\Integrations\DockerHub\DockerHubRepositories: the workspace's Docker Hub
 * account. Its repositories and tags for the deploy dialog (kept a few minutes), and the
 * docker.io registry login it keeps, so deploys pull its private images.
 */
import { createHash } from 'node:crypto';
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { ContainerRegistry } from '@/server/models/ContainerRegistry';
import { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { IntegrationFailed } from '../IntegrationFailed';
import { asList } from '../php';
import { DockerHubClient } from './DockerHubClient';

type Json = Record<string, unknown>;

export interface HubRepository {
    namespace: string;
    name: string;
    repository: string;
    private: boolean;
    description: string | null;
    pushedAt: string | null;
    pulls: number | null;
    url: string;
}

export interface HubList {
    repositories: HubRepository[];
    namespaces: { name: string; count: number }[];
    error: string | null;
}

export interface HubTag {
    name: string;
    pushedAt: string | null;
    size: number | null;
    digest: string | null;
    platforms: string[];
    port: number | null;
}

const CACHE_MINUTES = 5;

function split(repository: string): [string, string] {
    const lower = repository.toLowerCase();
    const at = lower.indexOf('/');

    return at === -1 ? [lower, ''] : [lower.slice(0, at), lower.slice(at + 1)];
}

export class DockerHubRepositories {
    static readonly KEY = 'App\\Support\\Integrations\\DockerHub\\DockerHubRepositories';
    static readonly PROVIDER = 'docker-hub';
    // A Docker ID or organization name, and a repository name in one.
    static readonly NAMESPACE_PATTERN = '/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/i';
    static readonly REPOSITORY_PATTERN = '/^[a-z0-9]+(?:[._-][a-z0-9]+)*\\/[a-z0-9]+(?:[._-][a-z0-9]+)*$/';
    static readonly TAG_PATTERN = '/^[\\w][\\w.-]{0,127}$/';

    static make(): DockerHubRepositories {
        return app.bound(DockerHubRepositories.KEY) ? app.make<DockerHubRepositories>(DockerHubRepositories.KEY) : new DockerHubRepositories();
    }

    static async account(workspace: Workspace | number): Promise<Integration | null> {
        return Integration.query()
            .where('workspace_id', typeof workspace === 'number' ? workspace : workspace.id)
            .where('provider', DockerHubRepositories.PROVIDER)
            .oldest('id')
            .first();
    }

    static client(integration: Integration): DockerHubClient {
        return new DockerHubClient(integration.credential('username'), integration.credential('token'));
    }

    static organizations(text: unknown): string[] {
        const names = String(text ?? '')
            .trim()
            .toLowerCase()
            .split(/[\s,]+/);
        const out: string[] = [];
        for (const name of names) if (name !== '' && !out.includes(name)) out.push(name);

        return out;
    }

    /** The account's own namespace first, then its organizations. */
    static namespaces(integration: Integration): string[] {
        const username = integration.credential('username').toLowerCase();
        const organizations = DockerHubRepositories.organizations(integration.credential('organizations')).filter((name) => name !== username);

        return [username, ...organizations];
    }

    static async forget(integration: Integration): Promise<void> {
        await Cache.forget(DockerHubRepositories.cacheKey(integration, 'repositories'));
    }

    /** Every repository in the account's namespaces, most recently pushed first, as the deploy dialog and the account page show them. */
    async list(integration: Integration): Promise<HubList> {
        const key = DockerHubRepositories.cacheKey(integration, 'repositories');
        const cached = await Cache.get<unknown>(key);
        if (cached !== null && typeof cached === 'object') return cached as HubList;

        const client = DockerHubRepositories.client(integration);
        const repositories: HubRepository[] = [];
        const namespaces: { name: string; count: number }[] = [];
        let error: string | null = null;
        for (const namespace of DockerHubRepositories.namespaces(integration)) {
            let found: Json[];
            try {
                found = await client.repositories(namespace);
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                error ??= e.message;
                if (e.refusedCredentials()) break;
                continue;
            }
            namespaces.push({ name: namespace, count: found.length });
            for (const row of found) {
                const name = typeof row.name === 'string' ? row.name : null;
                if (name === null || (typeof row.repository_type === 'string' && row.repository_type !== 'image')) continue;
                repositories.push({
                    namespace,
                    name,
                    repository: namespace + '/' + name,
                    private: Boolean(row.is_private ?? false),
                    description: typeof row.description === 'string' && row.description !== '' ? row.description : null,
                    pushedAt: typeof row.last_updated === 'string' ? row.last_updated : null,
                    pulls: typeof row.pull_count === 'number' && Number.isInteger(row.pull_count) ? row.pull_count : null,
                    url: 'https://hub.docker.com/r/' + namespace + '/' + name,
                });
            }
        }
        const sorted = repositories
            .map((r, index) => ({ r, index }))
            .sort((a, b) => {
                const x = String(b.r.pushedAt ?? '');
                const y = String(a.r.pushedAt ?? '');
                return x < y ? -1 : x > y ? 1 : a.index - b.index;
            })
            .map(({ r }) => r);

        const list: HubList = { repositories: sorted, namespaces, error };
        if (error === null) await Cache.put(key, list as unknown as Json, now().addMinutes(CACHE_MINUTES));

        return list;
    }

    /** A repository's tags, newest push first, with their size, platforms and the port the image says it listens on. @throws IntegrationFailed */
    async tags(integration: Integration, repository: string): Promise<HubTag[]> {
        const [namespace, name] = split(repository);

        return (await Cache.remember(DockerHubRepositories.cacheKey(integration, 'tags:' + repository), now().addMinutes(2), async () =>
            (await DockerHubRepositories.client(integration).tags(namespace, name))
                .filter((tag) => typeof tag.name === 'string' && /^[\w][\w.-]{0,127}$/.test(tag.name))
                .map((tag) => DockerHubRepositories.tagRow(tag)),
        )) as HubTag[];
    }

    /** @throws IntegrationFailed */
    async tag(integration: Integration, repository: string, tag: string): Promise<HubTag | null> {
        const [namespace, name] = split(repository);

        return (await Cache.remember(DockerHubRepositories.cacheKey(integration, 'tag:' + repository + ':' + tag), now().addMinutes(CACHE_MINUTES), async () => {
            try {
                return DockerHubRepositories.tagRow(await DockerHubRepositories.client(integration).tag(namespace, name, tag));
            } catch (e) {
                if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return null;
                throw e;
            }
        })) as HubTag | null;
    }

    /** Whether the repository is in one of the account's namespaces. */
    static owns(integration: Integration, repository: string): boolean {
        return DockerHubRepositories.namespaces(integration).includes(split(repository)[0]);
    }

    private static tagRow(tag: Json): HubTag {
        const images = asList(tag.images ?? []).filter((i): i is Json => i !== null && typeof i === 'object');
        const platforms: string[] = [];
        let port: number | null = null;
        for (const image of images) {
            const os = typeof image.os === 'string' ? image.os : null;
            const arch = typeof image.architecture === 'string' ? image.architecture : null;
            if (os !== null && arch !== null && os !== 'unknown' && arch !== 'unknown') {
                const platform = os + '/' + arch + (typeof image.variant === 'string' && image.variant !== '' ? '/' + image.variant : '');
                if (!platforms.includes(platform)) platforms.push(platform);
            }
            for (const layer of asList(image.layers ?? [])) {
                if (port !== null || layer === null || typeof layer !== 'object') continue;
                const m = /\bEXPOSE\s+(?:map\[)?(\d{1,5})/i.exec(String((layer as Json).instruction ?? ''));
                if (m !== null && Number(m[1]) >= 1 && Number(m[1]) <= 65535) port = Number(m[1]);
            }
        }
        const digest = tag.digest ?? (images.length === 1 ? (images[0].digest ?? null) : null);

        return {
            name: String(tag.name ?? ''),
            pushedAt: typeof tag.tag_last_pushed === 'string' ? tag.tag_last_pushed : typeof tag.last_updated === 'string' ? tag.last_updated : null,
            size: typeof tag.full_size === 'number' && Number.isInteger(tag.full_size) ? tag.full_size : null,
            digest: typeof digest === 'string' && /^sha256:[a-f0-9]{64}$/.test(digest) ? digest : null,
            platforms,
            port,
        };
    }

    /**
     * Keeps the workspace's docker.io registry login in step with the account. A login for
     * another Docker Hub user is left as it is unless the person asks to use this account
     * for pulls instead. Returns linked, or other when another login is kept.
     */
    async syncLogin(integration: Integration, takeOver = false): Promise<string> {
        const workspace = await integration.related<Workspace>('workspace');
        const username = integration.credential('username');
        let login = await workspace.containerRegistries().where('host', ContainerRegistry.DOCKER_HUB).first();

        if (login !== null && login.integration_id !== integration.id && login.username.toLowerCase() !== username.toLowerCase() && !takeOver) {
            return 'other';
        }

        login ??= workspace.containerRegistries().make({ host: ContainerRegistry.DOCKER_HUB });
        const changed = !login.exists || login.username !== username || login.password !== integration.credential('token') || login.integration_id !== integration.id;
        if (changed) {
            const added = !login.exists;
            await login
                .fill({ username, password: integration.credential('token'), user_id: login.user_id ?? integration.created_by })
                .forceFill({ integration_id: integration.id })
                .save();
            await Activity.record(workspace, added ? 'registry.add' : 'registry.update', login.host, null, null, { username, via: 'Docker Hub' });
        }

        return 'linked';
    }

    /** Removes the registry login that came from the account. */
    async removeLogin(integration: Integration): Promise<boolean> {
        const workspace = await integration.related<Workspace>('workspace');
        const login = await workspace.containerRegistries().where('integration_id', integration.id).first();
        if (login === null) return false;
        await login.delete();
        await Activity.record(workspace, 'registry.remove', login.host, null, null, { via: 'Docker Hub' });

        return true;
    }

    async loginState(integration: Integration): Promise<{ state: string; username: string | null }> {
        const workspace = await integration.related<Workspace>('workspace');
        const login = await workspace.containerRegistries().where('host', ContainerRegistry.DOCKER_HUB).first();
        if (login === null) return { state: 'none', username: null };

        return login.integration_id === integration.id ? { state: 'linked', username: login.username } : { state: 'other', username: login.username };
    }

    private static cacheKey(integration: Integration, what: string): string {
        return 'integrations:docker-hub:' + integration.id + ':' + createHash('sha1').update(String(integration.fingerprint ?? ''), 'utf8').digest('hex') + ':' + what;
    }
}
