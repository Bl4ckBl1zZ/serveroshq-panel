/** App\Mcp\Tools\StatusPage\UpdateFleetStatusPage (update_fleet_status_page). */
import { cleanLayout } from '@/server/http/controllers/WorkspaceStatusPageController';
import { Rule, Validator } from '@/server/laravel/validation';
import { StatusPage } from '@/server/models/StatusPage';
import type { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Edition } from '@/server/support/Edition';
import { FleetStatusReport } from '@/server/support/StatusPages/FleetStatusReport';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Monitors } from '../Monitor/Monitors';
import { differs, filled, phpTrim, StatusPages } from './StatusPages';

type Row = Record<string, unknown>;

const FIELDS = ['enabled', 'public', 'slug', 'title', 'description', 'notice', 'notice_kind', 'show_uptime'];

const bool = (value: unknown): boolean => (value === '0' ? false : Boolean(value));

export class UpdateFleetStatusPage extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\StatusPage\\UpdateFleetStatusPage';

    name(): string {
        return 'update_fleet_status_page';
    }

    title(): string {
        return 'Change the fleet status page';
    }

    description(): string {
        return (
            'Changes the workspace’s fleet status page (one page with a section per machine; Scale), like Settings → Status page. Every argument is optional and only what you give changes; the page is created if there’s none. ' +
            '`enabled` publishes it (true; needs Scale) or takes it down. `public` false makes it members-only. `slug`: the address, /status/{slug} (3–60 lowercase letters, numbers and single dashes, unique across every status page, machine pages included). ' +
            '`title` (≤80), `description` (≤280), `notice` (≤500, a banner; `notice_kind` info, maintenance or incident) take an empty string to clear. `show_uptime`: the 90-day uptime bars. ' +
            'Which machines: `every_machine` true covers all of them, including ones connected later; `machines` sets exactly which (ids or names); `add_machines` / `remove_machines` change the list (from every machine, removing one makes a list of the rest). ' +
            '`monitors` sets exactly which uptime monitors that aren’t on a machine (a site hosted elsewhere) show, first, with their own uptime (ids or names; an empty list shows none); monitors on a machine come with it. ' +
            'Which services of a machine show, and their names and sections, come from that machine’s own status page settings (update_status_page, arrange_status_page). Check with the person before publishing or changing the address of a live page. Returns what changed, the settings and a preview. Noted in the activity log.'
        );
    }

    override inputSchema(): JsonSchema {
        const machines = (what: string) => Schema.array(Schema.machine('A machine: its id or name.'), what, 500);

        return Schema.object({
            enabled: Schema.boolean('Publish the page (true; needs Scale) or take it down (false).'),
            public: Schema.boolean('true: anyone with the link. false: only members of this workspace, signed in.'),
            slug: Schema.string('The address: /status/{slug}. 3–60 lowercase letters, numbers and single dashes.', null, 60),
            title: Schema.string('The page’s title (≤80). Empty: the workspace’s name.', null, 80),
            description: Schema.string('A line under the title (≤280). Empty to clear.', null, 280),
            notice: Schema.string('A banner at the top (≤500). Empty to clear.', null, 500),
            notice_kind: Schema.string('How the notice looks.', [...StatusPage.NOTICE_KINDS]),
            show_uptime: Schema.boolean('Show the 90-day uptime bars.'),
            every_machine: Schema.boolean('true: cover every machine, including ones connected later.'),
            machines: machines('Exactly the machines to cover.'),
            add_machines: machines('Machines to add to the page.'),
            remove_machines: machines('Machines to take off the page.'),
            monitors: Schema.array(Schema.string('An uptime monitor on no machine: its id or name.', null, 120), 'Exactly the uptime monitors on no machine to show (empty: none).', 200),
            new_machines: Schema.string(
                'How a covered machine with no status page of its own shows: machine (one row for the server, the default) or services (its running services).',
                ['machine', 'services'],
            ),
            tags: Schema.array(Schema.string('A tag: its id or name.', null, 120), 'Tags whose machines it also covers, including ones tagged later (empty: none). Only matters when not every_machine.', 100),
            machine_groups: Schema.array(Schema.string('Deprecated: a tag’s id or name. Use tags.', null, 120), 'Deprecated, use tags. Machine groups are tags now.', 100),
            layout: {
                ...Schema.object({
                    sections: Schema.array(
                        Schema.object(
                            {
                                name: Schema.string('The section’s heading (≤60).', null, 60),
                                components: Schema.array(Schema.string('A component key from get_fleet_status_page’s components, like 12:docker:abc.', null, 320), 'In the order they show.', 500),
                            },
                            ['components'],
                        ),
                        'Sections of its own, first on the page, each taking components from any machine.',
                        50,
                    ),
                    headings: {
                        type: 'object',
                        additionalProperties: { type: 'string', maxLength: 60 },
                        description: 'Headings for machines’ sections, keyed by machine id: {"12": "Game nodes · London"}. Empty to use the machine’s name.',
                    },
                    order: Schema.array(Schema.integer('A machine id.'), 'The order machines’ sections show in; the rest follow by name.', 500),
                }),
                description: 'The page’s own arrangement. Replaces the whole layout; {} clears it.',
            },
        });
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const valid = await this.validate(args, {
            enabled: ['sometimes', 'boolean'],
            public: ['sometimes', 'boolean'],
            slug: ['sometimes', 'string'],
            title: ['sometimes', 'nullable', 'string'],
            description: ['sometimes', 'nullable', 'string'],
            notice: ['sometimes', 'nullable', 'string'],
            notice_kind: ['sometimes', 'nullable', 'string'],
            show_uptime: ['sometimes', 'boolean'],
            every_machine: ['sometimes', 'boolean'],
            machines: ['sometimes', 'array', 'list', 'max:500'],
            'machines.*': [StatusPages.reference()],
            add_machines: ['sometimes', 'array', 'list', 'max:500'],
            'add_machines.*': [StatusPages.reference()],
            remove_machines: ['sometimes', 'array', 'list', 'max:500'],
            'remove_machines.*': [StatusPages.reference()],
            monitors: ['sometimes', 'array', 'list', 'max:200'],
            'monitors.*': [StatusPages.reference()],
            new_machines: ['sometimes', 'in:machine,services'],
            tags: ['sometimes', 'array', 'list', 'max:100'],
            'tags.*': [StatusPages.reference()],
            machine_groups: ['sometimes', 'array', 'list', 'max:100'],
            'machine_groups.*': [StatusPages.reference()],
            layout: ['sometimes', 'array'],
        } as never);
        const workspace = context.workspace;
        const page = await StatusPages.fleetPage(context);
        const has = (key: string) => Object.hasOwn(valid, key);
        if (has('machine_groups') && !has('tags')) {
            valid.tags = valid.machine_groups;
        }
        delete valid.machine_groups;

        const changes: Row = Object.fromEntries(Object.entries(valid).filter(([key]) => FIELDS.includes(key)));
        for (const flag of ['enabled', 'public', 'show_uptime']) {
            if (Object.hasOwn(changes, flag)) {
                changes[flag] = bool(changes[flag]);
            }
        }
        if (changes.slug !== undefined && changes.slug !== null) {
            changes.slug = phpTrim(String(changes.slug));
        }

        const listed = has('machines') || has('add_machines') || has('remove_machines');
        const arranged = has('new_machines') || has('tags') || has('layout');
        if (Object.keys(changes).length === 0 && !has('every_machine') && !listed && !has('monitors') && !arranged) {
            throw new ToolError('Nothing to change: give at least one setting, machines or monitors. get_fleet_status_page shows the page as it is.');
        }
        const every = has('every_machine') ? bool(valid.every_machine) : null;
        if (every === true && listed) {
            throw new ToolError('every_machine covers every machine, including ones connected later. To choose, give machines, add_machines or remove_machines without it.');
        }

        let ids = (page.machines ?? null) as number[] | null;
        if (every === true) {
            ids = null;
        } else if (every === false || listed) {
            let list: number[] = [];
            if (has('machines')) {
                for (const ref of valid.machines as unknown[]) list.push((await context.machine(ref)).id);
            } else {
                list = ids ?? ((await workspace.machines().whereNotNull('uid').orderBy('name').pluck('id')) as number[]);
            }
            for (const ref of (valid.add_machines ?? []) as unknown[]) {
                list.push((await context.machine(ref)).id);
            }
            const removed: number[] = [];
            for (const ref of (valid.remove_machines ?? []) as unknown[]) removed.push((await context.machine(ref)).id);
            ids = [...new Set(list.map((id) => Math.trunc(Number(id))))].filter((id) => !removed.includes(id));
        }

        let monitorIds: unknown[];
        if (has('monitors')) {
            monitorIds = [];
            for (const ref of valid.monitors as unknown[]) monitorIds.push((await Monitors.find(context, ref)).id);
        } else {
            monitorIds = (page.monitors ?? []) as number[];
        }

        const payload: Row = {
            enabled: Boolean(page.enabled),
            public: Boolean(page.public),
            slug: page.slug,
            title: page.title ?? null,
            description: page.description ?? null,
            notice: page.notice ?? null,
            notice_kind: page.notice_kind ?? null,
            show_uptime: Boolean(page.show_uptime),
            ...changes,
            machines: ids,
            monitors: monitorIds,
        };

        const unique = Rule.unique('workspace_status_pages', 'slug');
        if (page.exists) unique.ignore(page.id);
        const validator = Validator.make(
            payload,
            {
                enabled: ['required', 'boolean'],
                public: ['required', 'boolean'],
                slug: ['required', 'string', 'min:3', 'max:60', 'regex:/^[a-z0-9]+(?:-[a-z0-9]+)*$/', unique, Rule.unique('status_pages', 'slug')],
                title: ['nullable', 'string', 'max:80'],
                description: ['nullable', 'string', 'max:280'],
                notice: ['nullable', 'string', 'max:500'],
                notice_kind: ['nullable', Rule.in([...StatusPage.NOTICE_KINDS])],
                show_uptime: ['required', 'boolean'],
                machines: ['nullable', 'array', 'max:500'],
                'machines.*': ['integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
                monitors: ['nullable', 'array', 'max:200'],
                'monitors.*': ['integer', Rule.exists('monitors', 'id').where('workspace_id', workspace.id).whereNull('machine_id')],
            } as never,
            { 'monitors.*.exists': 'Only uptime monitors that aren’t on a machine go here; a machine’s monitors come with the machine.', ...StatusPages.MESSAGES },
        );
        if (await validator.fails()) {
            throw new ToolError('Invalid arguments: ' + validator.errors().all().join(' '));
        }
        const data = (await validator.validated()) as Row;

        if (data.enabled && !workspace.hasFleetStatusPage()) {
            throw new ToolError(
                (Edition.selfHosted() ? 'One status page for every machine needs a ServerOS license (Settings › License).' : 'One status page for every machine comes with Scale.') +
                    (page.enabled ? ' (This page is still switched on from before: set enabled to false to switch it off.)' : ''),
            );
        }

        const before = this.snapshot(page);
        const machines = data.machines as unknown[] | null | undefined;
        const monitors = data.monitors as unknown[] | null | undefined;
        page.fill({
            enabled: Boolean(data.enabled),
            public: Boolean(data.public),
            slug: data.slug,
            title: filled(data.title ?? null) ? phpTrim(String(data.title)) : null,
            description: filled(data.description ?? null) ? phpTrim(String(data.description)) : null,
            notice: filled(data.notice ?? null) ? phpTrim(String(data.notice)) : null,
            notice_kind: filled(data.notice ?? null) ? (data.notice_kind ?? 'info') : null,
            show_uptime: Boolean(data.show_uptime),
            machines: machines !== null && machines !== undefined ? [...new Set(machines.map((id) => Math.trunc(Number(id))))] : null,
            monitors: monitors !== null && monitors !== undefined && monitors.length > 0 ? [...new Set(monitors.map((id) => Math.trunc(Number(id))))] : null,
        });
        if (has('new_machines')) {
            page.new_machines = String(valid.new_machines);
        }
        if (has('tags')) {
            const tags: number[] = [];
            for (const ref of valid.tags as unknown[]) tags.push(await StatusPages.tag(context, String(ref)));
            page.tags = tags.length === 0 ? null : [...new Set(tags)];
        }
        if (has('layout')) {
            page.layout = cleanLayout((valid.layout ?? {}) as Row) as WorkspaceStatusPage['layout'];
        }
        page.workspace_id = workspace.id;
        const after = this.snapshot(page);
        const changed = Object.keys(after).filter((field) => differs(after[field], before[field]));
        const created = !page.exists;

        if (created || changed.length > 0) {
            await page.save();
            await context.record('status_page.fleet', page.title || workspace.name, null, { enabled: page.enabled });
        } else {
            AuditContext.nothingChanged();
        }

        const notes: string[] = [];
        if (!created && changed.length === 0) {
            notes.push('Nothing changed: the page already had those settings.');
        }
        if (Object.hasOwn(changes, 'notice_kind') && !page.notice) {
            notes.push('notice_kind only applies with a notice; there’s none.');
        }
        if (Array.isArray(page.machines) && page.machines.length === 0 && !filled(page.monitors ?? null)) {
            notes.push('The page covers no machines and no monitors, so it has nothing to show.');
        }
        if (!page.enabled) {
            notes.push('The page is switched off: visitors get “not found”. Set enabled to true to publish it.');
        } else if (!(await page.live())) {
            notes.push(
                Edition.selfHosted() ? 'The page is switched on but isn’t served: the fleet page needs a ServerOS license.' : 'The page is switched on but isn’t served: the fleet page needs Scale.',
            );
        }

        return {
            created,
            changed,
            page: await StatusPages.fleetSettings(page),
            preview: StatusPages.preview(await new FleetStatusReport(page).toArray()),
            settingsUrl: context.url('/settings/status-page'),
            notes,
        };
    }

    private snapshot(page: WorkspaceStatusPage): Row {
        return {
            enabled: Boolean(page.enabled),
            public: Boolean(page.public),
            slug: page.slug,
            title: page.title ?? null,
            description: page.description ?? null,
            notice: page.notice ?? null,
            notice_kind: page.notice ? (page.notice_kind ?? null) : null,
            show_uptime: Boolean(page.show_uptime),
            machines: page.machines ?? null,
            monitors: page.monitors ?? null,
            tags: page.tags ?? null,
            new_machines: page.new_machines ?? 'machine',
            layout: page.layout ?? null,
        };
    }
}
