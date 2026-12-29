/**
 * App\Http\Controllers\ActivityController (app/Http/Controllers/ActivityController.php):
 * the workspace's activity log, filtered, and its CSV export.
 *
 *   index   GET  {workspace}/activity         workspace.activity.index   (workspace/Activity)
 *   export  GET  {workspace}/activity/export  workspace.activity.export
 */
import { sql, type RawBuilder } from 'kysely';
import { driver } from '@/server/db';
import { Gate } from '@/server/auth/gate';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Rule } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import { ActivityGroups, type ActivityGroup } from '@/server/support/Activity/ActivityGroups';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Device } from '@/server/support/Audit/Device';
import { inertia } from '../inertia';
import type { Request } from '../Request';
import { HttpResponse } from '../responses';
import type { Handler } from '../types';

export const PAGE = 50;
export const WHEN: Record<string, number> = { today: 1, '7d': 7, '30d': 30 };

/** What an AI agent did: any of them, or one kind (AgentRuns). */
export const AGENTS = ['any', 'fixes', 'assistant', 'mcp', 'api', 'task'];

/** Laravel's JSON path column `meta->agent`, per driver. */
function metaAgent(): RawBuilder<unknown> {
    if (driver() === 'pgsql') return sql`("meta"->>'agent')`;
    if (driver() === 'mysql' || driver() === 'mariadb') return sql`json_unquote(json_extract(\`meta\`, '$."agent"'))`;
    return sql`json_extract("meta", '$."agent"')`;
}

export interface Person {
    value: string;
    name: string;
    avatar: string | null;
    left: boolean;
    match: [string, string];
}

type Filters = Partial<Record<'who' | 'person' | 'group' | 'machine' | 'agent' | 'when' | 'from' | 'to' | 'tz' | 'q' | 'before', string>>;

export interface Origin {
    source: string | null;
    client: string | null;
    device: string | null;
    ip: string | null;
    userAgent: string | null;
    requestId: string | null;
}

// ----- time zones (CarbonImmutable in the reader's zone) -----

function zoneParts(ms: number, tz: string): [number, number, number, number, number, number] {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    }).formatToParts(new Date(ms));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return [get('year'), get('month'), get('day'), get('hour'), get('minute'), get('second')];
}

function zoneOffset(ms: number, tz: string): number {
    const [y, mo, d, h, mi, s] = zoneParts(ms, tz);
    return Date.UTC(y, mo - 1, d, h, mi, s) - Math.floor(ms / 1000) * 1000;
}

/** The UTC instant of a wall-clock time in a zone. */
function zoned(y: number, mo: number, d: number, h: number, mi: number, s: number, msPart: number, tz: string): Carbon {
    const guess = Date.UTC(y, mo - 1, d, h, mi, s, msPart);
    let at = guess - zoneOffset(guess, tz);
    at = guess - zoneOffset(at, tz);
    return Carbon.createFromTimestampMs(at);
}

function startOfDayIn(y: number, mo: number, d: number, tz: string): Carbon {
    return zoned(y, mo, d, 0, 0, 0, 0, tz);
}

function endOfDayIn(y: number, mo: number, d: number, tz: string): Carbon {
    return zoned(y, mo, d, 23, 59, 59, 999, tz);
}

function ymd(date: string): [number, number, number] {
    const [y, mo, d] = date.split('-').map(Number);
    return [y, mo, d];
}

// ----- the page -----

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machines = await workspace.machines().orderBy('name').get();
    const people = await peopleOf(workspace);
    const filters = await filtersOf(req, workspace, people);

    const query = queryFor(workspace, filters, people).with('user', 'machine');
    if (filters.before !== undefined) query.where('id', '<', Math.trunc(Number(filters.before)));
    const entries = await query.orderByDesc('id').limit(PAGE + 1).get();

    const details = await Gate.allows('manageMachines', workspace);
    const origin = await Gate.allows('manageSettings', workspace);

    const rows = [];
    for (const a of entries.slice(0, PAGE)) {
        const actor = await ActivityLine.actor(a);
        const machine = a.machine_id === null ? null : await a.related<Machine | null>('machine');
        rows.push({
            id: a.id,
            at: (a.created_at as Carbon).toIso8601String(),
            user: actor === null ? null : { name: actor.name, avatar: actor.avatar, support: actor.support },
            machine: machine ? { id: machine.id, name: machine.name, provider: machine.provider } : null,
            action: a.action,
            via: via(a),
            origin: origin ? originOf(a) : null,
            ...ActivityLine.describe(a, details),
        });
    }

    return inertia('workspace/Activity', {
        workspace: await workspace.toPageProps(),
        machines: machines.map((m) => ({ id: m.id, name: m.name, provider: m.provider })),
        people: people.map(({ match: _match, ...rest }) => rest),
        groups: ActivityGroups.options(),
        filters: {
            who: filters.who ?? null,
            person: filters.person ?? null,
            group: filters.group ?? null,
            machine: filters.machine !== undefined ? Math.trunc(Number(filters.machine)) : null,
            agent: filters.agent ?? null,
            when: filters.when ?? null,
            from: filters.from ?? null,
            to: filters.to ?? null,
            q: filters.q ?? null,
        },
        entries: rows,
        hasMore: entries.length > PAGE,
        keepDays: workspace.activityRetentionDays(),
        canExport: origin,
    });
};

export const exportCsv: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);

    const people = await peopleOf(workspace);
    const filters = await filtersOf(req, workspace, people);
    delete filters.before;
    const filtered = Object.keys(filters).some((k) => k !== 'tz');
    await Activity.record(workspace, 'activity.export', null, null, null, filtered ? { filtered: true } : {});

    const file = `activity-${workspace.slug}-${now().format('Y-m-d')}.csv`;

    // The callback of streamDownload, run here: the export entry above is already in the log.
    const lines = [
        csvLine(['Time (UTC)', 'Who', 'Email', 'By ServerOS Support', 'Source', 'MCP client', 'Action', 'What happened', 'Machine', 'Details', 'IP address', 'User agent', 'Request ID']),
    ];
    // 500 entries at a time, newest first: only the text is kept.
    const entries = async function* () {
        for (let before: number | null = null; ; ) {
            const query = queryFor(workspace, filters, people).with('user', 'machine').orderByDesc('id').limit(500);
            const page: Activity[] = await (before === null ? query : query.where('activities.id', '<', before)).get();
            yield* page;
            if (page.length < 500) return;
            before = page[page.length - 1].id;
        }
    };
    for await (const a of entries()) {
        const line = ActivityLine.describe(a, true);
        const actor = await ActivityLine.actor(a);
        const origin = originOf(a);
        const machine = a.machine_id === null ? null : await a.related<Machine | null>('machine');
        const what = line.leads ? [line.subject, line.verb] : [line.verb, line.subject];
        lines.push(
            csvLine(
                [
                    (a.created_at as Carbon).utc().format('Y-m-d H:i:s'),
                    actor?.name ?? 'ServerOS',
                    actor?.email ?? '',
                    actor?.support ? 'yes' : 'no',
                    origin.source ?? '',
                    origin.client ?? '',
                    a.action,
                    [...what, line.after].filter((w) => w !== null && w !== '' && w !== '0').join(' ').trim(),
                    machine?.name ?? '',
                    line.detail ?? '',
                    origin.ip ?? '',
                    origin.userAgent ?? '',
                    origin.requestId ?? '',
                ].map(cell),
            ),
        );
    }

    return new HttpResponse(lines.join(''), 200, {
        'content-type': 'text/csv; charset=UTF-8',
        'content-disposition': `attachment; filename=${file}`,
    });
};

// `export` is a reserved word: the route's method name maps to exportCsv.
export { exportCsv as export };

/** fputcsv($out, $fields, escape: ''): quoted when a field has a comma, quote, space, tab or line break. */
function csvLine(fields: string[]): string {
    return fields.map((f) => (/[,"\n\r\t ]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f)).join(',') + '\n';
}

// A leading =, +, - or @ would run as a spreadsheet formula: the apostrophe stops it.
function cell(value: unknown): string {
    const text = value === null || value === undefined ? '' : String(value);
    return /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
}

export function via(a: Activity): { source: string | null; client: string | null; workflow: string | null } {
    const origin = originOf(a);
    const workflow = (a.meta ?? {}).workflow ?? null;

    return {
        source: a.impersonation_session_id !== null ? 'support' : origin.source,
        client: origin.client,
        workflow: origin.source === 'workflow' && typeof workflow === 'string' ? workflow : null,
    };
}

export function originOf(a: Activity): Origin {
    const hidden = a.impersonation_session_id !== null || !a.byPerson() || a.source === 'workflow';
    const meta = (a.meta ?? {}) as Record<string, unknown>;
    const via = meta.via ?? null;
    let client: string | null = null;
    if (['mcp', 'api', 'scim'].includes(via as string) && typeof meta.client === 'string') client = meta.client;
    else if (typeof via === 'string' && AuditContext.CHATS.includes(via)) client = via;

    return {
        source: a.source ?? (via === 'mcp' ? 'mcp' : null),
        client,
        device: hidden ? null : Device.label(a.user_agent),
        ip: hidden ? null : a.ip,
        userAgent: hidden ? null : a.user_agent,
        requestId: a.request_id,
    };
}

/** Members, then people who left, then accounts that are gone (by the name and email kept on their entries). */
export async function peopleOf(workspace: Workspace): Promise<Person[]> {
    const members = await workspace.members().orderBy('name').get();
    const logged = Activity.query().where('workspace_id', workspace.id).whereNotNull('user_id').modifyQuery((qb) => qb.select('user_id'));
    const former = await User.query()
        .whereIn('id', logged as never)
        .whereNotIn(
            'id',
            members.map((m) => m.id),
        )
        .orderBy('name')
        .get();
    const deleted = await Activity.query()
        .where('workspace_id', workspace.id)
        .whereNull('user_id')
        .whereNull('impersonation_session_id')
        .whereNotNull('actor_name')
        .select('actor_email', sql`max(actor_name) as actor_name`)
        .groupBy('actor_email')
        .orderBy('actor_name')
        .get();

    const user = (u: User, left: boolean): Person => ({ value: String(u.id), name: u.name, avatar: u.avatar, left, match: ['user', String(u.id)] });

    return [
        ...members.map((u) => user(u, false)),
        ...former.map((u) => user(u, true)),
        ...deleted.map(
            (a): Person => ({
                value: AuditContext.goneKey(a.actor_email ?? String(a.actor_name ?? '')),
                name: String(a.actor_name ?? ''),
                avatar: null,
                left: true,
                match: a.actor_email !== null ? ['email', a.actor_email] : ['name', String(a.actor_name ?? '')],
            }),
        ),
    ];
}

async function filtersOf(req: Request, workspace: Workspace, people: Person[]): Promise<Filters> {
    const data = await req.validate({
        who: ['nullable', Rule.in(['people', 'system', 'support'])],
        person: ['nullable', 'string', Rule.in(people.map((p) => p.value))],
        group: ['nullable', Rule.in(Object.keys(ActivityGroups.GROUPS))],
        machine: ['nullable', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        agent: ['nullable', Rule.in(AGENTS)],
        when: ['nullable', Rule.in(Object.keys(WHEN))],
        from: ['nullable', 'date_format:Y-m-d'],
        to: ['nullable', 'date_format:Y-m-d', 'after_or_equal:from'],
        tz: ['nullable', 'timezone:all'],
        q: ['nullable', 'string', 'max:100'],
        before: ['nullable', 'integer', 'min:1'],
    });

    const out: Filters = {};
    for (const [key, value] of Object.entries(data)) {
        if (value !== null && value !== undefined && value !== '') out[key as keyof Filters] = String(value);
    }
    return out;
}

function queryFor(workspace: Workspace, filters: Filters, people: Person[]): Builder<Activity> {
    const tz = filters.tz ?? 'UTC';
    const [ty, tmo, td] = zoneParts(now().getTime(), tz);
    let from: Carbon | null = null;
    if (filters.when !== undefined) {
        const day = new Date(Date.UTC(ty, tmo - 1, td - (WHEN[filters.when] - 1)));
        from = startOfDayIn(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), tz);
    } else if (filters.from !== undefined) {
        from = startOfDayIn(...ymd(filters.from), tz);
    }
    const to = filters.when === undefined && filters.to !== undefined ? endOfDayIn(...ymd(filters.to), tz) : null;
    const person = filters.person !== undefined ? (people.find((p) => p.value === filters.person) ?? null) : null;

    const query = Activity.query().where('workspace_id', workspace.id);
    if (filters.who === 'people') query.scope('byPeople');
    if (filters.who === 'system') query.scope('bySystem');
    if (filters.who === 'support') query.whereNotNull('impersonation_session_id');
    if (person !== null) {
        if (person.match[0] === 'user') query.where('user_id', Math.trunc(Number(person.match[1])));
        else
            query
                .whereNull('user_id')
                .whereNull('impersonation_session_id')
                .where(person.match[0] === 'email' ? 'actor_email' : 'actor_name', person.match[1]);
    }
    if (filters.group) ActivityGroups.scope(query, filters.group as ActivityGroup);
    if (filters.machine) query.where('machine_id', Math.trunc(Number(filters.machine)));
    if (filters.agent) {
        if (filters.agent === 'any') query.whereRaw(sql`${metaAgent()} is not null`);
        else query.whereRaw(sql`${metaAgent()} = ${filters.agent}`);
    }
    if (from !== null) query.where('created_at', '>=', from);
    if (to !== null) query.where('created_at', '<=', to);
    if (filters.q) search(query, filters.q);

    return query;
}

function search(query: Builder<Activity>, text: string): void {
    for (const term of text.trim().split(/\s+/).slice(0, 5)) {
        if (term === '') continue;
        const like = `%${term}%`;
        const stem = term
            .toLowerCase()
            .replace(/(ed|ing|es|s)$/, '')
            .replace(/([b-df-hj-np-tv-z])\1$/, '$1');
        query.where((q: Builder<Activity>) => {
            q.whereLike('subject', like);
            if (Array.from(stem).length >= 3) q.orWhere((w: Builder<Activity>) => w.whereLike('action', `%${stem}%`));
            q.orWhere((w: Builder<Activity>) => w.whereLike('actor_name', like));
            q.orWhereHas('machine', (m) => m.whereLike('name', like));
            q.orWhereHas('user', (u) => u.whereLike('name', like));
        });
    }
}
