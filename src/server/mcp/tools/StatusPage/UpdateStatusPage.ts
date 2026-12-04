/** App\Mcp\Tools\StatusPage\UpdateStatusPage (update_status_page). */
import { StatusPage } from '@/server/models/StatusPage';
import { StatusReport } from '@/server/support/StatusPages/StatusReport';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { type Entry, phpTrim, StatusPages } from './StatusPages';

type Row = Record<string, unknown>;

const FIELDS = ['enabled', 'public', 'slug', 'title', 'description', 'notice', 'notice_kind', 'include_new', 'show_uptime'];

export class UpdateStatusPage extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\StatusPage\\UpdateStatusPage';

    name(): string {
        return 'update_status_page';
    }

    title(): string {
        return 'Change a machine’s status page';
    }

    description(): string {
        return (
            'Changes a machine’s status page, like the Status page tab of its settings. Every argument but machine is optional and only what you give changes. ' +
            '`enabled` publishes the page (true) or takes it down (false); turning it on needs Pro or Scale. `public` false makes it members-only. `slug` is the address, /status/{slug} on the main ServerOS domain (3–60 lowercase letters, numbers and single dashes, unique across every status page). ' +
            '`title` (≤80), `description` (≤280) and `notice` (≤500, a banner at the top; `notice_kind` info, maintenance or incident) take an empty string to clear them. `include_new`: whether services and monitors found later show by default (the ones there now keep showing as they do). `show_uptime`: the 90-day uptime bars. ' +
            '`services`: per-service or per-monitor changes, [{service, shown?, label?}], where service is a service key/name/label/app:<name> or monitor:<id>; label is the name on the page (≤60; empty to go back to the suggested name); section, for a monitor only, puts it in a section of its own named that (≤60, like “Cloud (UK)”; empty to put it back with the other monitors). Services and monitors you don’t list keep their settings. ' +
            'If the machine has no page yet, one is created (switched off unless you set enabled). Publishing makes the page visible to anyone with the link when it’s public: check with the person before publishing or changing the address of a live page. ' +
            'To group services into sections, use arrange_status_page. Returns what changed, the page’s settings and a preview of what visitors will see. Noted in the activity log.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                machine: Schema.machine(),
                enabled: Schema.boolean('Publish the page (true) or take it down (false). Needs Pro or Scale to turn on.'),
                public: Schema.boolean('true: anyone with the link. false: only members of this workspace, signed in.'),
                slug: Schema.string('The address: /status/{slug}. 3–60 lowercase letters, numbers and single dashes.', null, 60),
                title: Schema.string('The page’s title (≤80). Empty: the machine’s name.', null, 80),
                description: Schema.string('A line under the title (≤280). Empty to clear.', null, 280),
                notice: Schema.string('A banner at the top of the page (≤500), for an incident or planned work. Empty to clear.', null, 500),
                notice_kind: Schema.string('How the notice looks.', [...StatusPage.NOTICE_KINDS]),
                include_new: Schema.boolean('Show services and monitors found from now on, by default.'),
                show_uptime: Schema.boolean('Show the 90-day uptime bars.'),
                services: Schema.array(
                    Schema.object(
                        {
                            service: Schema.string('A service (key, name, label or app:<name>) or a monitor (monitor:<id>).', null, 300),
                            shown: Schema.boolean('Show it on the page.'),
                            label: Schema.string('Its name on the page (≤60). Empty: the suggested name.', null, 60),
                            only_during_problems: Schema.boolean('true: on the page only while it isn’t working (degraded or down), off it while it’s fine. Implies shown.'),
                            section: Schema.string('Monitors only: a section of its own on the page, named this (≤60). Empty: with the other monitors.', null, 60),
                        },
                        ['service'],
                    ),
                    'Per-service and per-monitor changes. Ones not listed keep their settings.',
                    500,
                ),
            },
            ['machine'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const valid = await this.validate(args, {
            machine: ['required', StatusPages.reference()],
            enabled: ['sometimes', 'boolean'],
            public: ['sometimes', 'boolean'],
            slug: ['sometimes', 'string'],
            title: ['sometimes', 'nullable', 'string'],
            description: ['sometimes', 'nullable', 'string'],
            notice: ['sometimes', 'nullable', 'string'],
            notice_kind: ['sometimes', 'nullable', 'string'],
            include_new: ['sometimes', 'boolean'],
            show_uptime: ['sometimes', 'boolean'],
            services: ['sometimes', 'array', 'list', 'max:500'],
            'services.*': ['array:service,shown,label,only_during_problems,section'],
            'services.*.section': ['sometimes', 'nullable', 'string', 'max:60'],
            'services.*.service': ['required', 'string', 'max:300'],
            'services.*.shown': ['sometimes', 'boolean'],
            'services.*.label': ['sometimes', 'nullable', 'string', 'max:60'],
            'services.*.only_during_problems': ['sometimes', 'boolean'],
        } as never);

        const changes: Row = Object.fromEntries(Object.entries(valid).filter(([key]) => FIELDS.includes(key)));
        const listed = (valid.services ?? []) as Row[];
        if (Object.keys(changes).length === 0 && listed.length === 0) {
            throw new ToolError('Nothing to change: give at least one setting or a services list. get_status_page shows the page as it is.');
        }
        for (const flag of ['enabled', 'public', 'include_new', 'show_uptime']) {
            if (Object.hasOwn(changes, flag)) {
                changes[flag] = toBool(changes[flag]);
            }
        }
        if (changes.slug !== undefined && changes.slug !== null) {
            changes.slug = phpTrim(String(changes.slug));
        }

        const machine = await context.machine(valid.machine);
        const page = await StatusPages.machinePage(context, machine);
        const config = await StatusPages.config(page, (changes.include_new as boolean | undefined) ?? null);

        const seen = new Set<string>();
        for (const change of listed) {
            const target = await StatusPages.resolve(context, machine, String(change.service));
            const key = target.key;
            if (seen.has(key)) {
                throw new ToolError(`“${String(change.service)}” is listed twice in services (it’s ${key}). List each service once.`);
            }
            seen.add(key);

            const entry: Entry = config[key] ? { ...config[key] } : { shown: Boolean(page.include_new), label: null };
            if (!config[key] && !Object.hasOwn(change, 'shown') && phpTrim(String(change.label ?? '')) !== '') {
                entry.shown = true;
            }
            if (Object.hasOwn(change, 'shown')) {
                entry.shown = toBool(change.shown);
            }
            if (Object.hasOwn(change, 'label')) {
                const label = phpTrim(String(change.label ?? ''));
                entry.label = label === '' ? null : label;
            }
            if (Object.hasOwn(change, 'only_during_problems')) {
                if (toBool(change.only_during_problems)) {
                    entry.shown = true;
                    entry.quiet = true;
                } else {
                    delete entry.quiet;
                }
            }
            if (Object.hasOwn(change, 'section')) {
                if (!key.startsWith('monitor:')) {
                    throw new ToolError(`Only monitors take a section here; “${String(change.service)}” is a service. Use arrange_status_page to put services in sections.`);
                }
                const section = phpTrim(String(change.section ?? ''));
                delete entry.section;
                if (section !== '') {
                    entry.section = section;
                }
            }
            if (!entry.shown) {
                delete entry.quiet;
            }
            config[key] = entry;
        }

        const data = await StatusPages.validateMachinePage(context.workspace, page, StatusPages.payload(page, changes, config));
        const saved = await StatusPages.saveMachinePage(context, machine, page, data);

        await machine.load('statusPage', 'serviceGroups');
        page.setRelation('machine', machine);
        const report = new StatusReport(page);

        const notes: string[] = [];
        if (saved.changed.length === 0 && !saved.created) {
            notes.push('Nothing changed: the page already had those settings.');
        }
        if (Object.hasOwn(changes, 'notice_kind') && !page.notice) {
            notes.push('notice_kind only applies with a notice; there’s none.');
        }
        if (page.enabled && !(await page.live())) {
            notes.push('The page is switched on but isn’t served: status pages need Pro or Scale.');
        }
        if (!page.enabled) {
            notes.push('The page is switched off: visitors get “not found”. Set enabled to true to publish it.');
        }

        return {
            machine: { id: machine.id, name: machine.name },
            created: saved.created,
            changed: saved.changed,
            page: await StatusPages.settings(page),
            preview: StatusPages.preview(await report.toArray()),
            settingsUrl: context.url(`/machines/${machine.id}/settings/status`),
            notes,
        };
    }
}

/** PHP's (bool) on what the boolean rule let through (true, false, 1, 0, '1', '0'). */
function toBool(value: unknown): boolean {
    return value === '0' ? false : Boolean(value);
}
