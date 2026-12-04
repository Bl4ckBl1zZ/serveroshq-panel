/** App\Mcp\Tools\Workspace\GetActivity (get_activity): the activity log, newest first. */
import { sql, type RawBuilder } from 'kysely';
import { driver } from '@/server/db';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { PAGE } from '@/server/http/controllers/ActivityController';
import { Carbon } from '@/server/laravel/carbon';
import { boolval } from '@/server/laravel/php';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { User } from '@/server/models/User';
import type { Builder } from '@/server/orm/Builder';
import { ActivityGroups, type ActivityGroup } from '@/server/support/Activity/ActivityGroups';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Rules } from './Rules';

type Person = ['user', number] | ['actor_email' | 'actor_name', string];

/** Laravel's JSON path column `meta->via`, per driver. */
function metaVia(): RawBuilder<unknown> {
    if (driver() === 'pgsql') return sql`("meta"->>'via')`;
    if (driver() === 'mysql' || driver() === 'mariadb') return sql`json_unquote(json_extract(\`meta\`, '$."via"'))`;
    return sql`json_extract("meta", '$."via"')`;
}

export class GetActivity extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workspace\\GetActivity';
    static readonly MAX_LIMIT = 100;

    name(): string {
        return 'get_activity';
    }

    title(): string {
        return 'Read the activity log';
    }

    description(): string {
        return (
            'The workspace’s activity log, newest first, as the dashboard’s Activity page shows it: deploys, restarts, console commands, settings changes, members and roles, and things that happened on their own (machines going quiet, services stopping, monitors going down, backups failing, workflows running). Kept for 90 to 365 days depending on the plan (`keepDays` says how long here). ' +
            'Each entry has `what`, the sentence the dashboard shows (like “Ada restarted umami on web-1” or “web-1 stopped reporting”), its parts, `action` (like service.restart or monitor.down), who did it (null when it happened on its own; `support` true when ServerOS Support did it for the workspace), the machine, when (`at`, ISO 8601), `source` (web, mcp, workflow, machine, api or system), and `viaMcp`: whether it was done through MCP, with `client`, the AI app or API key it came from. Console commands are shown word for word only to people who can manage machines. ' +
            'Filters: machine; who (people, system, or support for what ServerOS Support did); person (a member’s id, email or name, “me”, or someone who has left, by name or email); group (a kind of action as the page groups them: ' +
            Object.keys(ActivityGroups.GROUPS).join(', ') +
            '); action (an action or how it starts: “service” for all service actions, “monitor.down”, “backup”); viaMcp; since and until (ISO 8601 dates or times). For older entries pass `before` = the `nextCursor` of the previous answer.'
        );
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object({
            machine: Schema.machine('Only entries about this machine: its id or name.'),
            who: Schema.string('Only what people did (people), only what happened on its own (system), or only what ServerOS Support did for the workspace (support).', ['people', 'system', 'support']),
            person: Schema.string('Only what this person did: their user id, email or name, or “me” for the person you act as. People who have left are found too.', null, 255),
            group: Schema.string('Only this kind of action, as the Activity page groups them.', Object.keys(ActivityGroups.GROUPS)),
            action: Schema.string('Only entries whose action is this or starts with it, like “service”, “service.restart”, “machine.maintenance” or “workflow”.', null, 60),
            viaMcp: Schema.boolean('true: only what was done through MCP (by AI apps and API keys); false: only what wasn’t.'),
            since: Schema.string('Only entries at or after this time (ISO 8601, like 2026-05-01 or 2026-05-01T09:00:00Z).', null, 40),
            until: Schema.string('Only entries at or before this time (ISO 8601). A date alone means the end of that day.', null, 40),
            limit: Schema.integer(`How many entries to return (default ${PAGE}).`, 1, GetActivity.MAX_LIMIT),
            before: Schema.integer('For older entries: the nextCursor from the previous answer.', 1),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(Rules.given(args), {
            machine: ['nullable', 'max:120', Rules.reference],
            who: ['nullable', 'string', 'in:people,system,support'],
            group: ['nullable', 'string', 'in:' + Object.keys(ActivityGroups.GROUPS).join(',')],
            person: ['nullable', 'max:255', Rules.reference],
            action: ['nullable', 'string', 'max:60'],
            viaMcp: ['nullable', 'boolean'],
            since: ['nullable', 'string', 'max:40', 'date'],
            until: ['nullable', 'string', 'max:40', 'date'],
            limit: ['nullable', 'integer', 'min:1', `max:${GetActivity.MAX_LIMIT}`],
            before: ['nullable', 'integer', 'min:1'],
        });

        const workspace = context.workspace;
        const machine: Machine | null = (data.machine ?? null) !== null ? await context.machine(data.machine) : null;
        const person = (data.person ?? null) !== null ? await this.person(context, String(data.person)) : null;
        const since = data.since != null ? Carbon.parse(String(data.since)).utc() : null;
        const until = data.until != null ? this.until(String(data.until)) : null;
        if (since !== null && until !== null && since.gt(until)) {
            throw new ToolError('since is after until: nothing can match. Swap them?');
        }
        const viaMcp = data.viaMcp != null ? boolval(data.viaMcp) : null;
        const action = data.action != null ? String(data.action).trim().toLowerCase().replace(/\.+$/, '') : null;
        const limit = Math.trunc(Number(data.limit ?? PAGE));
        const who = (data.who ?? null) as string | null;

        const query = Activity.query().where('workspace_id', workspace.id).with('user', 'machine');
        if (who === 'people') query.scope('byPeople');
        if (who === 'system') query.scope('bySystem');
        if (machine) query.where('machine_id', machine.id);
        if (who === 'support') query.whereNotNull('impersonation_session_id');
        if (person) {
            if (person[0] === 'user') query.where('user_id', person[1]);
            else query.whereNull('user_id').whereNull('impersonation_session_id').where(person[0], person[1]);
        }
        if (data.group) ActivityGroups.scope(query, data.group as ActivityGroup);
        if (action !== null && action !== '') query.whereRaw(sql`substr(action, 1, ${Array.from(action).length}) = ${action}`);
        if (viaMcp === true) query.whereRaw(sql`${metaVia()} = ${'mcp'}`);
        if (viaMcp === false) {
            query.where((w: Builder<Activity>) => w.whereNull('meta').orWhereRaw(sql`${metaVia()} is null`).orWhereRaw(sql`${metaVia()} != ${'mcp'}`));
        }
        if (since) query.where('created_at', '>=', since);
        if (until) query.where('created_at', '<=', until);
        if (data.before) query.where('id', '<', Math.trunc(Number(data.before)));
        const entries = await query.orderByDesc('id').limit(limit + 1).get();

        const details = await context.can(WorkspacePermission.ManageMachines);
        const page = entries.slice(0, limit);
        const hasMore = entries.length > limit;

        const shown: Record<string, unknown>[] = [];
        for (const a of page) shown.push(await this.entry(a, details));

        const params = new URLSearchParams();
        if (who) params.set('who', who);
        if (machine) params.set('machine', String(machine.id));
        const queryString = params.toString();

        return {
            entries: shown,
            hasMore,
            nextCursor: hasMore ? page[page.length - 1].id : null,
            keepDays: workspace.activityRetentionDays(),
            url: context.url('/activity' + (queryString !== '' ? `?${queryString}` : '')),
        };
    }

    private async entry(a: Activity, details: boolean): Promise<Record<string, unknown>> {
        const line = ActivityLine.describe(a, details);
        const meta = (a.meta ?? {}) as Record<string, unknown>;
        const via = meta.via ?? null;
        const user = a.user_id == null ? null : await a.related<User | null>('user');
        const machine = a.machine_id == null ? null : await a.related<Machine | null>('machine');

        let who: Record<string, unknown> | null = null;
        if (a.impersonation_session_id != null) who = { id: null, name: (await ActivityLine.actor(a))?.name ?? AuditContext.SUPPORT, support: true };
        else if (user !== null) who = { id: user.id, name: user.name, support: false };
        else if (a.actor_name != null) who = { id: null, name: a.actor_name, support: false };

        return {
            id: a.id,
            at: a.created_at!.toIso8601String(),
            what: await ActivityLine.sentence(a, line),
            action: a.action,
            who,
            source: a.source,
            verb: line.verb,
            subject: line.subject,
            after: line.after,
            detail: line.detail,
            tone: line.tone,
            machine: machine ? { id: machine.id, name: machine.name } : null,
            viaMcp: via === 'mcp',
            viaApi: via === 'api',
            client: via === 'mcp' || via === 'api' ? (meta.client ?? null) : null,
        };
    }

    private async person(context: McpContext, reference: string): Promise<Person> {
        const ref = reference.trim();
        if (ref.toLowerCase() === 'me') return ['user', context.user.id];

        const workspace = context.workspace;
        const lower = ref.toLowerCase();
        const members = () => workspace.members();
        const past = () => User.query().whereIn('id', Activity.query().where('workspace_id', workspace.id).whereNotNull('user_id').modifyQuery((qb) => qb.select('user_id')));

        if (/^\d+$/.test(ref)) {
            const found = (await members().whereKey(Number(ref)).first()) ?? (await past().whereKey(Number(ref)).first());
            if (found !== null) return ['user', found.id];
        }

        if (ref.includes('@')) {
            const found =
                (await members().whereRaw(sql`lower(email) = ${lower}`).first()) ??
                ((await context.can(WorkspacePermission.ManageSettings)) ? await past().whereRaw(sql`lower(email) = ${lower}`).first() : null);
            if (found !== null) return ['user', found.id];
        }

        let named: User[] = await members().whereRaw(sql`lower(name) = ${lower}`).get();
        if (named.length === 0) named = await past().whereRaw(sql`lower(name) = ${lower}`).get();
        if (named.length === 1) return ['user', named[0].id];
        if (named.length > 1) {
            throw new ToolError(`Several people are called “${ref}”: use their id (${named.map((u) => u.id).join(', ')}) or, for members, their email.`);
        }

        const column = ref.includes('@') ? 'actor_email' : 'actor_name';
        const snapshot = await Activity.query()
            .where('workspace_id', workspace.id)
            .whereNull('user_id')
            .whereNull('impersonation_session_id')
            .whereRaw(sql`lower(${sql.ref(column)}) = ${lower}`)
            .value<string>(column);
        if (typeof snapshot === 'string') return [column, snapshot];

        throw new ToolError(`No one called “${ref}” has been in ${workspace.name}. Use a member’s id, email or name, or “me”.`);
    }

    private until(value: string): Carbon {
        const at = Carbon.parse(value).utc();
        return /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? at.endOfDay() : at;
    }
}
