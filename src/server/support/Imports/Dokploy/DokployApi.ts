/**
 * App\Support\Imports\Dokploy\DokployApi (app/Support/Imports/Dokploy/DokployApi.php): reads a
 * Dokploy install through its API, with an API key made in Dokploy (Settings, Profile, API
 * keys): every project, then each service in full, since project.all lists them only by name.
 * Read only; it calls nothing that changes Dokploy.
 */
import { ConnectionException, Http, type Response } from '@/server/httpClient';
import { __, type Replace } from '@/server/laravel/translator';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { PinnedAddress } from '@/server/support/Integrations/PinnedAddress';
import { asList, isArray, truthy } from '@/server/support/Integrations/php';
import { ImportFailed } from '../ImportFailed';
import { DokploySnapshot, type Snapshot } from './DokploySnapshot';

const TIMEOUT = 20;

const t = (text: string, replace: Replace = {}): string => __(text, replace);

class TooLarge extends Error {}

export class DokployApi {
    /** The largest answer ServerOS reads from Dokploy: one service's settings are a few kilobytes. */
    static readonly MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

    constructor(
        private readonly url: string,
        private readonly key: string,
    ) {}

    /** The address as kept: its scheme, host, port and path, without /api or a trailing slash. */
    static normalise(url: string): string | null {
        return PinnedAddress.normalise(url, '#/api(/.*)?$#');
    }

    async read(): Promise<Snapshot> {
        const projects = await this.get('project.all');
        if (!Array.isArray(projects)) {
            throw new ImportFailed(t('That address answered, but not like Dokploy does. Check it’s the address you open Dokploy at.'), 'url');
        }

        const trees: Record<string, unknown>[] = [];
        let count = 0;
        let skipped = 0;
        for (const project of projects as unknown[]) {
            if (!isArray(project) || Array.isArray(project) || typeof project.projectId !== 'string') continue;
            const environments = asList(project.environments).filter(
                (e): e is Record<string, unknown> => isArray(e) && !Array.isArray(e) && typeof (e as Record<string, unknown>).environmentId === 'string',
            );
            const services: Record<string, unknown>[] = [];
            // project.all leaves out each environment's env; every service's own row carries it.
            const shared: Record<string, string> = {};
            for (const environment of environments) {
                for (const kind of DokploySnapshot.KINDS) {
                    const list = environment[kind === 'application' ? 'applications' : kind] ?? [];
                    for (const listed of isArray(list) ? asList(list) : []) {
                        const id = isArray(listed) && !Array.isArray(listed) ? (listed as Record<string, unknown>)[`${kind}Id`] : null;
                        if (typeof id !== 'string') continue;
                        if (count >= DokploySnapshot.MAX_SERVICES) {
                            skipped++;
                            continue;
                        }
                        const row = await this.get(`${kind}.one`, { [`${kind}Id`]: id });
                        if (!isArray(row)) continue;
                        services.push({ ...(Array.isArray(row) ? Object.fromEntries(row.map((v, i) => [String(i), v])) : row), kind, environmentId: environment.environmentId });
                        const own = !Array.isArray(row) && isArray(row.environment) && !Array.isArray(row.environment) ? (row.environment as Record<string, unknown>).env : null;
                        if (typeof own === 'string' && own !== '') {
                            shared[environment.environmentId as string] ??= own;
                        }
                        count++;
                    }
                }
            }
            const drop = new Set(['applications', ...DokploySnapshot.KINDS]);
            trees.push({
                project,
                tags: asList(project.projectTags)
                    .map((link) => (isArray(link) && isArray((link as Record<string, unknown>).tag) ? (link as Record<string, unknown>).tag : null))
                    .filter((tag) => truthy(tag)),
                environments: environments.map((e) => ({
                    ...Object.fromEntries(Object.entries(e).filter(([key]) => !drop.has(key))),
                    env: typeof e.env === 'string' && e.env !== '' ? e.env : (shared[e.environmentId as string] ?? ''),
                })),
                services,
            });
        }

        const servers = await this.optional('server.all');
        const version = await this.optional('settings.getDokployVersion');

        return DokploySnapshot.make(
            trees,
            isArray(servers) ? asList(servers).filter((s): s is Record<string, unknown> => isArray(s)) : [],
            typeof version === 'string'
                ? version
                : isArray(version) && typeof (version as Record<string, unknown>).version === 'string'
                  ? ((version as Record<string, unknown>).version as string)
                  : null,
            DokploySnapshot.capped(skipped),
        );
    }

    /** A call that older Dokploy versions, or keys without the right role, may not have. */
    private async optional(procedure: string): Promise<unknown> {
        try {
            return await this.get(procedure);
        } catch (e) {
            if (e instanceof ImportFailed) return null;
            throw e;
        }
    }

    /** What Dokploy answered, decoded. */
    private async get(procedure: string, query: Record<string, string> = {}): Promise<unknown> {
        const address = `${this.url}/api/${procedure}`;
        let options: Record<string, unknown>;
        try {
            options = await PinnedAddress.options(address);
        } catch (e) {
            if (e instanceof IntegrationFailed) throw new ImportFailed(e.message, 'url');
            throw e;
        }

        let response: Response;
        for (let attempt = 1; ; attempt++) {
            // Stopped once it's more than any answer of Dokploy's needs, so a server answering forever can't fill the panel's memory.
            let tooLarge = false;
            const limit = {
                progress: (_total: number, received: number) => {
                    if (received > DokployApi.MAX_RESPONSE_BYTES) {
                        tooLarge = true;
                        throw new TooLarge('Too large.');
                    }
                },
            };
            try {
                response = await Http.withOptions({ ...options, ...limit })
                    .withHeaders({ 'x-api-key': this.key, Accept: 'application/json' })
                    .timeout(TIMEOUT)
                    .get(address, query);
            } catch (e) {
                if (tooLarge) {
                    throw new ImportFailed(
                        t('Dokploy’s answer for :procedure was larger than ServerOS reads. Export the project from Dokploy and import the file instead.', { procedure }),
                    );
                }
                if (e instanceof ConnectionException) {
                    throw new ImportFailed(t('ServerOS couldn’t reach Dokploy at that address. Check it’s right and that this panel can reach it.'), 'url');
                }
                throw e;
            }
            // Dokploy limits how fast a key can call it; wait out a short limit.
            const wait = Math.trunc(Number(response.header('Retry-After') || 2)) || 0;
            if (response.status() === 429 && attempt < 4 && wait <= 10) {
                await new Promise((resolve) => setTimeout(resolve, Math.max(1, wait) * 1000));
                continue;
            }
            break;
        }

        if (response.status() === 401 || response.status() === 403) {
            throw new ImportFailed(t('Dokploy turned down that API key. Make a new one in Dokploy under Settings, Profile, API keys, as an owner or admin.'), 'api_key');
        }
        if (response.status() === 404 && Object.keys(query).length === 0) {
            throw new ImportFailed(t('That address answered, but not like Dokploy does. Check it’s the address you open Dokploy at.'), 'url');
        }
        // Counted as it arrives too, but a server that sends it all at once is only seen here.
        if (Buffer.byteLength(response.body()) > DokployApi.MAX_RESPONSE_BYTES) {
            throw new ImportFailed(
                t('Dokploy’s answer for :procedure was larger than ServerOS reads. Export the project from Dokploy and import the file instead.', { procedure }),
            );
        }
        if (!response.successful()) {
            throw new ImportFailed(t('Dokploy answered :procedure with an error (:status).', { procedure, status: String(response.status()) }));
        }
        const body = response.json();
        if (body === null || body === undefined) {
            throw new ImportFailed(t('That address answered, but not like Dokploy does. Check it’s the address you open Dokploy at.'), 'url');
        }

        return body;
    }
}
