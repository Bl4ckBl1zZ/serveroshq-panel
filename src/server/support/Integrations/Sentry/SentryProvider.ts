/**
 * App\Support\Integrations\Sentry\SentryProvider: Sentry, for a release per deploy. An app
 * is linked to one of the organization's projects from its deploy settings; each deploy and
 * roll back is sent as an IntegrationEvent (DeliversEvents).
 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import type { Integration } from '@/server/models/Integration';
import type { IntegrationEvent } from '@/server/models/IntegrationEvent';
import { Capability } from '../Capability';
import { rawurlencode } from '../cloud';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import type { DeliversEvents } from '../Incidents/DeliversEvents';
import { IntegrationFailed } from '../IntegrationFailed';
import { Provider, type ProviderContract } from '../Provider';
import { SentryClient } from './SentryClient';

type Row = Record<string, unknown>;

export interface SentryProject {
    id: string;
    slug: string;
    name: string;
    platform: string | null;
}

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const meta = (integration: Integration): Row => (integration.meta ?? {}) as Row;
/** array_filter($list, fn ($v) => $v !== null && $v !== '') */
const present = (record: Row): Row => Object.fromEntries(Object.entries(record).filter(([, v]) => v !== null && v !== undefined && v !== ''));

export class SentryProvider extends Provider implements DeliversEvents {
    override readonly contracts: readonly ProviderContract[] = ['DeliversEvents'];

    static readonly SLUG = '/^[a-z0-9][a-z0-9_-]{0,99}$/';

    key(): string {
        return 'sentry';
    }

    name(): string {
        return 'Sentry';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'token',
                label: Provider.t('Auth token'),
                help: Provider.t('In Sentry, open Settings › Personal Tokens and make one with project:read, project:releases and org:read.'),
                link: 'https://sentry.io/settings/account/api/auth-tokens/',
                linkLabel: Provider.t('Open Sentry'),
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:20', 'max:300', 'regex:/^\\S+$/'],
            }),
            new ConnectField({
                key: 'organization',
                label: Provider.t('Organization slug'),
                secret: false,
                help: Provider.t('The name in your Sentry address, like acme in acme.sentry.io.'),
                placeholder: 'acme',
                rules: ['required', 'string', 'max:100', 'regex:' + SentryProvider.SLUG],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Releases];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const slug = String(credentials.organization ?? '').trim().toLowerCase();
        const organization = await new SentryClient(credentials.token ?? '').get('organizations/' + rawurlencode(slug) + '/');
        const links = isRow(organization.links) ? organization.links : {};
        const region = String(SentryProvider.region(links.regionUrl ?? null) ?? '');
        const projects = await new SentryClient(credentials.token ?? '', region).get('organizations/' + rawurlencode(slug) + '/projects/', { per_page: 100 });

        return new ConnectedAccount(String(organization.name ?? slug), {
            organization: String(organization.name ?? slug),
            slug: String(organization.slug ?? slug),
            organization_url: SentryProvider.region(links.organizationUrl ?? null, null),
            region_url: region,
            projects: Object.keys(projects).length,
        });
    }

    override async summary(integration: Integration): Promise<string> {
        const apps = await integration.apps().count();
        if (apps === 0) return Provider.t('No app sends releases yet');
        if (apps === 1) return Provider.t('Releases for 1 app');

        return Provider.t('Releases for :count apps', { count: apps });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        return [
            { label: Provider.t('Organization'), value: String(meta(integration).organization ?? integration.credential('organization')) },
            { label: Provider.t('Projects'), value: String(Math.trunc(Number(meta(integration).projects ?? 0)) || 0) },
        ];
    }

    /** The organization's projects, from Sentry at most every few minutes. */
    async projects(integration: Integration): Promise<SentryProject[]> {
        return Cache.remember<SentryProject[]>(`integrations:${integration.id}:sentry-projects`, now().addMinutes(5), async () => {
            const list: SentryProject[] = [];
            for (const project of Object.values(await this.client(integration).get(this.org(integration) + 'projects/', { per_page: 100 }))) {
                if (isRow(project) && typeof project.slug === 'string') {
                    list.push({
                        id: String(project.id ?? ''),
                        slug: project.slug,
                        name: String(project.name ?? project.slug),
                        platform: typeof project.platform === 'string' ? project.platform : null,
                    });
                }
            }
            list.sort((a, b) => {
                const x = a.name.toLowerCase();
                const y = b.name.toLowerCase();
                return x === y ? 0 : x < y ? -1 : 1;
            });

            return list;
        });
    }

    releaseUrl(integration: Integration, version: string, projectId: string | null): string {
        const orgUrl = meta(integration).organization_url;
        const base = typeof orgUrl === 'string' ? orgUrl.replace(/\/+$/, '') : SentryClient.URL + '/organizations/' + rawurlencode(this.slug(integration));

        return base + '/releases/' + rawurlencode(version) + '/' + (projectId !== null && projectId !== '' ? '?project=' + rawurlencode(projectId) : '');
    }

    /** How many issues Sentry first saw in the release, or null when it has no such release. @throws IntegrationFailed */
    async newIssues(integration: Integration, version: string, projectId: string | null): Promise<number | null> {
        let release: Row;
        try {
            release = await this.client(integration).get(this.org(integration) + 'releases/' + rawurlencode(version) + '/', present({ project: projectId, health: 0 }));
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return null;
            throw e;
        }
        for (const project of Object.values(isRow(release.projects) || Array.isArray(release.projects) ? (release.projects as Row) : {})) {
            if (isRow(project) && String(project.id ?? '') === String(projectId ?? '') && project.newGroups !== undefined && project.newGroups !== null) {
                return Math.trunc(Number(project.newGroups));
            }
        }

        return release.newGroups !== undefined && release.newGroups !== null ? Math.trunc(Number(release.newGroups)) : null;
    }

    async deliver(integration: Integration, event: IntegrationEvent): Promise<Row> {
        const version = String(event.input('version') ?? '');
        const project = String(event.input('project') ?? '');
        if (version === '' || project === '') return { skipped: true };
        const client = this.client(integration);
        const org = this.org(integration);
        const result = (event.result ?? {}) as Row;
        let done: Row = isRow(result.steps) ? { ...result.steps } : {};
        const steps = async (more: Row): Promise<void> => {
            done = { ...done, ...more };
            await event.forceFill({ result: { ...((event.result ?? {}) as Row), steps: done } }).save();
        };
        const release = org + 'releases/' + rawurlencode(version) + '/';

        if (!('release' in done)) {
            if (event.action === 'rollback') {
                let exists = true;
                try {
                    await client.get(release);
                } catch (e) {
                    if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
                    exists = false;
                }
                if (!exists) await this.createRelease(client, org, event, version, project);
            } else {
                await this.createRelease(client, org, event, version, project);
            }
            await steps({ release: true });
        }

        if (!('deploy' in done)) {
            await client.post(
                release + 'deploys/',
                present({
                    environment: String(event.input('environment') || 'production'),
                    name: event.input('name'),
                    url: event.input('url'),
                    projects: [project],
                    dateFinished: event.input('finished_at'),
                }),
            );
            await steps({ deploy: true });
        }

        if (event.action === 'release' && !('finalized' in done)) {
            await client.put(release, { dateReleased: event.input('finished_at') ?? now().toIso8601String() });
            await steps({ finalized: true });
        }

        return { steps: done, url: this.releaseUrl(integration, version, event.input('project_id')) };
    }

    eventLabel(event: IntegrationEvent): string {
        if (event.action === 'release') return Provider.t('Release and deploy');
        if (event.action === 'rollback') return Provider.t('Rolled back to');

        return Provider.t('Sent');
    }

    private async createRelease(client: SentryClient, org: string, event: IntegrationEvent, version: string, project: string): Promise<void> {
        const commit = event.input('commit');
        const repo = event.input('repo');
        const body = present({
            version,
            projects: [project],
            ref: commit,
            commits: commit !== null && repo !== null ? [present({ id: commit, repository: repo, message: event.input('message') })] : null,
        });

        try {
            await client.post(org + 'releases/', body);
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.INVALID || !('commits' in body)) throw e;
            delete body.commits;
            await client.post(org + 'releases/', body);
        }
    }

    private client(integration: Integration): SentryClient {
        return new SentryClient(integration.credential('token'), String(SentryProvider.region(meta(integration).region_url ?? null) ?? ''));
    }

    // The token only ever goes to Sentry's own hosts, whatever a response says.
    private static region(url: unknown, fallback: string | null = SentryClient.URL): string | null {
        // Parsed as the HTTP client parses it, so a `\` can't hide another host behind sentry.io.
        let host = '';
        if (typeof url === 'string' && url.startsWith('https://')) {
            try {
                host = new URL(url).hostname.toLowerCase();
            } catch {
                host = '';
            }
        }

        return host === 'sentry.io' || host.endsWith('.sentry.io') ? (url as string).replace(/\/+$/, '') : fallback;
    }

    private slug(integration: Integration): string {
        return String(meta(integration).slug ?? integration.credential('organization'));
    }

    private org(integration: Integration): string {
        return 'organizations/' + rawurlencode(this.slug(integration)) + '/';
    }
}
