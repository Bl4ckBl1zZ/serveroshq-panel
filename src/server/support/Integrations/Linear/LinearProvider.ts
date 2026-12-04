/**
 * App\Support\Integrations\Linear\LinearProvider: opens a Linear issue when something
 * stays broken, comments as it changes and closes it when it's fixed.
 */
import { now } from '@/server/laravel/clock';
import type { Integration } from '@/server/models/Integration';
import type { IntegrationEvent } from '@/server/models/IntegrationEvent';
import { IntegrationIncident } from '@/server/models/IntegrationIncident';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { Problem } from '../Incidents/Problem';
import type { RoutesIncidents } from '../Incidents/RoutesIncidents';
import { IntegrationFailed } from '../IntegrationFailed';
import { asList, asRecord, filled, mbSubstr, truthy } from '../php';
import { Provider, type ProviderContract } from '../Provider';
import { LinearClient } from './LinearClient';

const TEAM = 'query($id: String!) { team(id: $id) { id key name states { nodes { id name type position } } projects(first: 100) { nodes { id name state } } } issueLabels(first: 250) { nodes { id name team { id } } } }';

type Pick = { id: string; name: string };

export interface LinearSettings {
    team: { id: string; name: string; key: string } | null;
    project: Pick | null;
    label: Pick | null;
    done: Pick | null;
    monitors: boolean;
    minutes: number;
    machines: boolean;
    cves: boolean;
}

export interface LinearOptions {
    teams: { id: string; key: string; name: string }[];
    team: { id: string; key: string; name: string } | null;
    projects: Pick[];
    labels: Pick[];
    done: Pick | null;
}

export class LinearProvider extends Provider implements RoutesIncidents {
    static readonly MINUTES = 10;

    override readonly contracts: readonly ProviderContract[] = ['RoutesIncidents'];

    key(): string {
        return 'linear';
    }

    name(): string {
        return 'Linear';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'api_key',
                label: Provider.t('Personal API key'),
                help: Provider.t('In Linear, open Settings › Security & access › Personal API keys and make a key. ServerOS opens, comments on and closes issues as you.'),
                link: 'https://linear.app/settings/account/security',
                linkLabel: Provider.t('Open Linear settings'),
                placeholder: 'lin_api_…',
                rules: ['required', 'string', 'min:20', 'max:200', 'regex:/^\\S+$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Issues];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const data = await new LinearClient(credentials.api_key ?? '').query('query { viewer { id name } organization { id name urlKey } teams(first: 100) { nodes { id } } }');
        const organization = String(asRecord(data.organization).name ?? 'Linear');
        const urlKey = asRecord(data.organization).urlKey;
        const viewer = asRecord(data.viewer).name;

        return new ConnectedAccount(organization, {
            organization,
            url_key: urlKey !== undefined && urlKey !== null ? String(urlKey) : null,
            viewer: viewer !== undefined && viewer !== null ? String(viewer) : null,
            teams: asList(asRecord(data.teams).nodes ?? []).length,
        });
    }

    override async summary(integration: Integration): Promise<string> {
        const team = this.current(integration).team;
        return team === null ? Provider.t('Pick a team for its issues') : Provider.t('Issues in :team', { team: team.name });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const s = this.current(integration);
        const out: { label: string; value: string }[] = [];
        if (integration.meta?.organization !== undefined && integration.meta?.organization !== null) out.push({ label: Provider.t('Workspace'), value: String(integration.meta.organization) });
        if (integration.meta?.viewer !== undefined && integration.meta?.viewer !== null) out.push({ label: Provider.t('Opens issues as'), value: String(integration.meta.viewer) });
        out.push({ label: Provider.t('Team'), value: s.team?.name ?? '–' });
        out.push({ label: Provider.t('Open issues'), value: String(await integration.incidents().whereNotNull('open_key').whereNotNull('external_id').count()) });
        return out;
    }

    current(integration: Integration): LinearSettings {
        const pick = (key: string): Pick | null => {
            const value = integration.setting(key);
            const r = asRecord(value);
            return value !== null && typeof value === 'object' && typeof r.id === 'string' ? { id: r.id, name: String(r.name ?? '') } : null;
        };
        const team = pick('team');
        const saved = integration.setting('team');

        return {
            team: team === null ? null : { ...team, key: saved !== null && typeof saved === 'object' ? String(asRecord(saved).key ?? '') : '' },
            project: pick('project'),
            label: pick('label'),
            done: pick('done'),
            monitors: truthy(integration.setting('monitors', true)),
            minutes: Math.max(0, Math.trunc(Number(integration.setting('minutes', LinearProvider.MINUTES))) || 0),
            machines: truthy(integration.setting('machines', true)),
            cves: truthy(integration.setting('cves', true)),
        };
    }

    wants(integration: Integration, problem: Problem): boolean {
        const s = this.current(integration);
        if (s.team === null) return false;
        const long = problem.since.lte(now().subMinutes(s.minutes));
        switch (problem.kind) {
            case Problem.MONITOR:
                return s.monitors && long;
            case Problem.MACHINE:
                return s.machines && long;
            case Problem.CVE:
                return s.cves && problem.critical;
            default:
                return false;
        }
    }

    settingsRules(_integration: Integration): Record<string, string[]> {
        return {
            team: ['required', 'string', 'max:64'],
            project: ['nullable', 'string', 'max:64'],
            label: ['nullable', 'string', 'max:64'],
            monitors: ['required', 'boolean'],
            minutes: ['required', 'integer', 'min:0', 'max:1440'],
            machines: ['required', 'boolean'],
            cves: ['required', 'boolean'],
        };
    }

    async settings(integration: Integration, data: Record<string, unknown>): Promise<Record<string, unknown>> {
        const options = await this.options(integration, String(data.team));
        const team = options.team;
        if (team === null) throw new IntegrationFailed(Provider.t('That team isn’t in this Linear workspace any more.'), IntegrationFailed.NOT_FOUND);
        const project = options.projects.find((p) => p.id === (data.project ?? null)) ?? null;
        const label = options.labels.find((l) => l.id === (data.label ?? null)) ?? null;
        if (filled(data.project ?? null) && project === null) throw new IntegrationFailed(Provider.t('That project isn’t in the team.'), IntegrationFailed.NOT_FOUND);
        if (filled(data.label ?? null) && label === null) throw new IntegrationFailed(Provider.t('That label isn’t in the team.'), IntegrationFailed.NOT_FOUND);

        return {
            team,
            project,
            label,
            done: options.done,
            monitors: truthy(data.monitors),
            minutes: Math.trunc(Number(data.minutes)) || 0,
            machines: truthy(data.machines),
            cves: truthy(data.cves),
        };
    }

    async settingsProps(integration: Integration): Promise<Record<string, unknown>> {
        return { ...this.current(integration) };
    }

    /** The teams, and for one team its projects, labels and where finished issues go. */
    async options(integration: Integration, teamId: string | null): Promise<LinearOptions> {
        const client = this.client(integration);
        const listed = asList(asRecord((await client.query('query { teams(first: 100) { nodes { id key name } } }')).teams).nodes ?? []);
        const teams = listed
            .filter((t) => t !== null && typeof t === 'object' && typeof asRecord(t).id === 'string')
            .map((t) => ({ id: String(asRecord(t).id), key: String(asRecord(t).key ?? ''), name: String(asRecord(t).name ?? '') }));
        const out: LinearOptions = { teams, team: null, projects: [], labels: [], done: null };
        if (teamId === null || teamId === '' || !teams.some((t) => t.id === teamId)) return out;

        const data = await client.query(TEAM, { id: teamId });
        const team = asRecord(data.team ?? {});
        const states = asList(asRecord(team.states).nodes ?? [])
            .filter((s) => s !== null && typeof s === 'object' && asRecord(s).type === 'completed')
            .map((s) => asRecord(s));
        states.sort((a, b) => (Number(a.position ?? 0) || 0) - (Number(b.position ?? 0) || 0));

        out.team = { id: String(team.id ?? teamId), key: String(team.key ?? ''), name: String(team.name ?? '') };
        out.done = states[0]?.id !== undefined && states[0]?.id !== null ? { id: String(states[0].id), name: String(states[0].name ?? '') } : null;
        for (const p of asList(asRecord(team.projects).nodes ?? [])) {
            const r = asRecord(p);
            if (p !== null && typeof p === 'object' && typeof r.id === 'string' && !['completed', 'canceled'].includes(r.state as string)) {
                out.projects.push({ id: r.id, name: String(r.name ?? '') });
            }
        }
        for (const l of asList(asRecord(data.issueLabels).nodes ?? [])) {
            const r = asRecord(l);
            const owner = l !== null && typeof l === 'object' ? (asRecord(r.team).id ?? null) : null;
            if (l !== null && typeof l === 'object' && typeof r.id === 'string' && (owner === null || owner === out.team.id)) {
                out.labels.push({ id: r.id, name: String(r.name ?? '') });
            }
        }

        return out;
    }

    async deliver(integration: Integration, event: IntegrationEvent): Promise<Record<string, unknown>> {
        const incident = await event.related<IntegrationIncident | null>('incident');
        if (!(incident instanceof IntegrationIncident)) return { skipped: true };
        const client = this.client(integration);

        switch (event.action) {
            case 'open':
                return this.open(integration, client, event, incident);
            case 'update':
                return this.comment(client, incident, this.body(event));
            case 'resolve':
                return this.close(integration, client, incident, (String(event.input('note') ?? '') + ' ServerOS closed this issue.').trim());
            default:
                return { skipped: true };
        }
    }

    eventLabel(event: IntegrationEvent): string {
        switch (event.action) {
            case 'open':
                return Provider.t('Opened an issue');
            case 'update':
                return Provider.t('Commented');
            case 'resolve':
                return Provider.t('Closed the issue');
            default:
                return Provider.t('Sent');
        }
    }

    private async open(integration: Integration, client: LinearClient, event: IntegrationEvent, incident: IntegrationIncident): Promise<Record<string, unknown>> {
        if (incident.external_id !== null) return { key: incident.external_key, url: incident.external_url };
        const s = this.current(integration);
        if (s.team === null) throw new IntegrationFailed(Provider.t('Pick a team for Linear’s issues first.'));
        const id = String(event.input('id') ?? '');
        let issue = event.attempts > 0 ? await this.find(client, id) : null;

        if (issue === null) {
            const input: Record<string, unknown> = {
                id: id !== '' ? id : null,
                teamId: s.team.id,
                projectId: s.project?.id ?? null,
                labelIds: s.label?.id !== undefined ? [s.label.id] : null,
                title: mbSubstr(event.subject, 0, 255),
                description: this.body(event) + '\n\nOpened by ServerOS. It comments here and closes this when it’s fixed.',
                priority: truthy(asRecord(event.payload).critical ?? true) ? 1 : 2,
            };
            const created = await client.query('mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }', {
                input: Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null)),
            });
            const made = asRecord(created.issueCreate).issue;
            issue = made !== null && typeof made === 'object' ? asRecord(made) : null;
        }
        if (issue === null || typeof issue.id !== 'string') throw new IntegrationFailed(Provider.t('Linear didn’t say which issue it opened.'));

        await incident
            .forceFill({
                external_id: issue.id,
                external_key: issue.identifier !== undefined && issue.identifier !== null ? mbSubstr(String(issue.identifier), 0, 40) : null,
                external_url: issue.url !== undefined && issue.url !== null ? mbSubstr(String(issue.url), 0, 500) : null,
            })
            .save();

        return { key: incident.external_key, url: incident.external_url };
    }

    private async find(client: LinearClient, id: string): Promise<Record<string, unknown> | null> {
        if (id === '') return null;
        let issue: unknown;
        try {
            issue = (await client.query('query($id: String!) { issue(id: $id) { id identifier url } }', { id })).issue ?? null;
        } catch (e) {
            if (e instanceof IntegrationFailed && (e.reason === IntegrationFailed.NOT_FOUND || e.reason === IntegrationFailed.INVALID)) return null;
            throw e;
        }
        return issue !== null && typeof issue === 'object' ? asRecord(issue) : null;
    }

    private async comment(client: LinearClient, incident: IntegrationIncident, body: string): Promise<Record<string, unknown>> {
        if (incident.external_id === null) return { skipped: true };
        await client.query('mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }', { input: { issueId: incident.external_id, body } });
        return { key: incident.external_key, url: incident.external_url };
    }

    private async close(integration: Integration, client: LinearClient, incident: IntegrationIncident, note: string): Promise<Record<string, unknown>> {
        if (incident.external_id === null) return { skipped: true };
        await this.comment(client, incident, note);
        let done = this.current(integration).done;
        const team = this.current(integration).team;
        if (done === null && team !== null) done = (await this.options(integration, team.id)).done;
        if (done !== null) {
            await client.query('mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }', { id: incident.external_id, input: { stateId: done.id } });
        }

        return { key: incident.external_key, url: incident.external_url, state: done?.name ?? null };
    }

    private body(event: IntegrationEvent): string {
        const payload = asRecord(event.payload);
        const lines = asList(payload.lines ?? []).map(String);
        const url = String(payload.url ?? '');
        return (lines.join('\n\n') + (url !== '' ? `\n\n[Open in ServerOS](${url})` : '')).trim();
    }

    private client(integration: Integration): LinearClient {
        return new LinearClient(integration.credential('api_key'));
    }
}
