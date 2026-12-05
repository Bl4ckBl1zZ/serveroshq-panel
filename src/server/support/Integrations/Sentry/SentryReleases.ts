/**
 * App\Support\Integrations\Sentry\SentryReleases: ties an app's deploys to the Sentry
 * project it's linked to: a release for each deploy, the older release marked deployed again
 * on a roll back, and SENTRY_RELEASE set on the app so its events say which release they're from.
 */
import { createHash } from 'node:crypto';
import { sql, type RawBuilder } from 'kysely';
import { driver } from '@/server/db';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { report } from '@/server/log';
import type { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { IntegrationApp } from '@/server/models/IntegrationApp';
import { IntegrationEvent } from '@/server/models/IntegrationEvent';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { CommitMessages } from '@/server/support/Deploys/CommitMessages';
import { IntegrationEvents } from '../Incidents/IntegrationEvents';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr } from '../php';
import { SentryProvider } from './SentryProvider';

type Row = Record<string, unknown>;

const NEW_ISSUES_MINUTES = 5;

/** PHP's (array) cast of a decoded JSON value. */
const asArray = (value: unknown): Row => (value !== null && typeof value === 'object' ? { ...(value as Row) } : value === null || value === undefined ? {} : { 0: value });

export interface SentryProps {
    accounts: { id: number; label: string }[];
    link: { integrationId: number; account: string; project: string; projectId: string | null; projectName: string; environment: string } | null;
    releases: Record<string, { url: string; newIssues: number | null }>;
    error: string | null;
}

export class SentryReleases {
    static readonly phpClass = 'App\\Support\\Integrations\\Sentry\\SentryReleases';
    static readonly ENV = 'SENTRY_RELEASE';

    static make(): SentryReleases {
        return app.bound(SentryReleases.phpClass) ? app.make<SentryReleases>(SentryReleases.phpClass) : new SentryReleases();
    }

    static link(machine: Machine, service: string): Promise<IntegrationApp | null> {
        return IntegrationApp.query()
            .where('machine_id', machine.id)
            .where('service', service)
            .whereHas('integration', (q) => q.where('provider', 'sentry').where('workspace_id', machine.workspace_id))
            .with('integration')
            .first();
    }

    /** The deploy job with SENTRY_RELEASE set, when the app is linked and deploys a commit. */
    static async withRelease(machine: Machine, job: Record<string, unknown>): Promise<Record<string, unknown>> {
        const commit = typeof job.commit === 'string' ? job.commit.toLowerCase() : '';
        if (commit === '' || typeof job.service !== 'string' || (await SentryReleases.link(machine, job.service)) === null) {
            return job;
        }

        return { ...job, env: { ...asArray(job.env), [SentryReleases.ENV]: commit } };
    }

    /** Called when a deploy or roll back finishes. */
    async jobFinished(job: DaemonJob): Promise<void> {
        if (job.state !== 'succeeded' || typeof job.service !== 'string' || !['deploy', 'rollback'].includes(job.kind)) return;
        try {
            const machine = (await job.related<Machine>('machine'))!;
            const link = await SentryReleases.link(machine, job.service);
            if (link === null) return;
            const integration = (await link.related<Integration>('integration'))!;
            if (integration.status !== Integration.CONNECTED) return;
            const spec = asArray(((job.command ?? {}) as Row).job);
            const result = asArray(job.result);
            const version = String(job.kind === 'rollback' ? (spec.release ?? result.commit ?? '') : (spec.commit ?? '')).toLowerCase();
            if (version === '') return;
            const repo = SentryReleases.repoName(spec.repo ?? null);
            const message = job.kind === 'deploy' && repo !== null ? await SentryReleases.message(machine, String(spec.repo), version) : null;

            await IntegrationEvents.queue(integration, job.kind === 'rollback' ? 'rollback' : 'release', `${job.service} on ${machine.name} · ${version.slice(0, 7)}`, {
                version,
                project: link.setting('project'),
                project_id: link.setting('project_id'),
                environment: link.setting('environment') ?? String(machine.environment),
                commit: version,
                repo,
                message,
                name: `${job.service} on ${machine.name}`,
                machine_id: machine.id,
                service: job.service,
                job_id: job.id,
                finished_at: (job.finished_at ?? now()).toIso8601String(),
            });
        } catch (e) {
            report(e);
        }
    }

    /** What the service page shows: the linked project and each kept version's release, with the count of new issues Sentry saw in it. */
    static async props(machine: Machine, service: string, commits: string[]): Promise<SentryProps> {
        const workspace = (await machine.related<Workspace>('workspace'))!;
        const accounts = await workspace.integrations().where('provider', 'sentry').orderBy('id').get();
        const out: SentryProps = {
            accounts: accounts.map((i: Integration) => ({ id: i.id, label: i.label })),
            link: null,
            releases: {},
            error: null,
        };
        const link = await SentryReleases.link(machine, service);
        if (link === null) return out;
        const integration = (await link.related<Integration>('integration'))!;
        const provider = integration.integrationProvider();
        const project = String(link.setting('project') ?? '');
        const projectId = link.setting('project_id');
        out.link = {
            integrationId: integration.id,
            account: integration.label,
            project,
            projectId,
            projectName: link.setting('name') ?? project,
            environment: link.setting('environment') ?? String(machine.environment),
        };
        if (!(provider instanceof SentryProvider)) return out;

        const shown = [...new Set(commits)].slice(0, 5);
        const versions = [...new Set(shown.map((c) => c.toLowerCase()))];
        const events =
            versions.length === 0
                ? []
                : await IntegrationEvent.query()
                      .where('integration_id', integration.id)
                      .whereIn('action', ['release', 'rollback'])
                      .where('state', 'sent')
                      .whereRaw(sql`${payloadVersion()} in (${sql.join(versions)})`)
                      .get();
        const sent = new Set(
            events
                .filter((e: IntegrationEvent) => {
                    const payload = (e.payload ?? {}) as Row;
                    return Number(payload.machine_id) === machine.id && payload.service === service;
                })
                .map((e: IntegrationEvent) => String(e.input('version') ?? '')),
        );

        for (const commit of shown) {
            const version = commit.toLowerCase();
            if (!sent.has(version)) continue;
            const key = `integrations:${integration.id}:sentry-release:` + sha1(version + '|' + (projectId ?? ''));
            let newIssues: unknown = await Cache.get(key);
            if (!isRow(newIssues) && out.error === null && integration.status === Integration.CONNECTED) {
                try {
                    newIssues = { count: await provider.newIssues(integration, version, projectId) };
                    await Cache.put(key, newIssues as Row, now().addMinutes(NEW_ISSUES_MINUTES));
                } catch (e) {
                    if (!(e instanceof IntegrationFailed)) throw e;
                    out.error = e.message;
                }
            }
            const count = isRow(newIssues) ? newIssues.count : null;
            out.releases[commit] = {
                url: provider.releaseUrl(integration, version, projectId),
                newIssues: Number.isInteger(count) ? (count as number) : null,
            };
        }

        return out;
    }

    /** "owner/name" from a repository's https address; null for uploads and anything else. */
    static repoName(url: unknown): string | null {
        if (typeof url !== 'string' || url.includes('/api/deploy-sources/')) return null;
        const m = /^https:\/\/[^/\s]+\/(.+?)(?:\.git)?\/?$/.exec(url);

        return m === null ? null : mbSubstr(m[1], 0, 200);
    }

    private static async message(machine: Machine, repo: string, commit: string): Promise<string | null> {
        let messages: Record<string, string>;
        try {
            messages = await CommitMessages.for((await machine.related<Workspace>('workspace'))!, repo, [commit]);
        } catch {
            return null;
        }
        const message = messages[commit] ?? null;

        return typeof message === 'string' ? mbSubstr(message, 0, 500) : null;
    }
}

/** The JSON path column `payload->version`, per driver. */
function payloadVersion(): RawBuilder<unknown> {
    if (driver() === 'pgsql') return sql`("payload"->>'version')`;
    if (driver() === 'mysql' || driver() === 'mariadb') return sql`json_unquote(json_extract(\`payload\`, '$."version"'))`;
    return sql`json_extract("payload", '$."version"')`;
}

function isRow(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sha1(value: string): string {
    return createHash('sha1').update(value).digest('hex');
}
