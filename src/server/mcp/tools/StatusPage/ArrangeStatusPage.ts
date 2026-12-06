/** App\Mcp\Tools\StatusPage\ArrangeStatusPage (arrange_status_page). */
import { transaction } from '@/server/db';
import type { UploadedFile } from '@/server/http/Request';
import { Validator } from '@/server/laravel/validation';
import { Monitor } from '@/server/models/Monitor';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { Machine } from '@/server/models/Machine';
import type { StatusPage } from '@/server/models/StatusPage';
import { Storage } from '@/server/storage';
import { type Report, StatusReport } from '@/server/support/StatusPages/StatusReport';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { RemoteImage } from '../../Support/RemoteImage';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { type Config, differs, phpTrim, StatusPages } from './StatusPages';

type Row = Record<string, unknown>;

/** A section as asked: `icon` is a URL to fetch, false to remove the icon, or null to leave it. */
interface Section {
    name: string;
    keys: string[];
    icon: string | false | null;
}

const MAX_ICONS = 10;

export class ArrangeStatusPage extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\StatusPage\\ArrangeStatusPage';

    name(): string {
        return 'arrange_status_page';
    }

    title(): string {
        return 'Organise a status page into sections';
    }

    description(): string {
        return (
            'Organises a machine’s status page in one go, for “tidy up my status page”. Call get_status_page first to see the services (and their suggested names) and the sections there now. ' +
            '`sections`: [{name, services, icon_url?}]: each section is a service group, so this also groups those services in the workspace’s services list (a service sits in one group at most; listing it here moves it out of any other). Groups belong to the workspace and can hold services from other machines too; a status page shows the part on its machine. A section with the name of an existing group (any case) updates that group; others are created. Each section holds exactly the services you list on this machine (keys, names, labels or app:<name>), and they’re shown on the page; what the group holds elsewhere stays. ' +
            'On the page, monitors always lead in their own section (“Websites”, or “Endpoints” when some aren’t websites), so they can’t go in a section; then sections follow in alphabetical order of name (not the order you give: name them to sort the way you want), then services in no section (headed “Services” when there are monitors). Within a section, services keep the order the machine reports them in. Long pages (more than two sections and eight items) fold each section to one line, opened when something in it is wrong. ' +
            '`labels`: [{service, label}] names on the page for services or monitors (≤60; empty for the suggested name). `hide_unlisted`: hide every service not in one of these sections. `monitors`: exactly which monitors show (the rest are hidden); left out, monitors keep their settings. `include_new`: whether services found later show by default. ' +
            '`icon_url`: a public https:// PNG/JPEG/WebP/GIF for the group in the dashboard (the public page doesn’t show icons); null removes the group’s icon. ' +
            '`remove_other_groups`: the groups with services on this machine that aren’t sections lose those services (they go back to the main list); a group holding nothing else is deleted. It needs `confirm` set to the machine’s name: ask the person first, since they may have made those groups themselves. ' +
            'Doesn’t publish the page or change its address (update_status_page does). Creates the page, switched off, if there’s none. Returns the sections and a preview of the page.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                machine: Schema.machine(),
                sections: Schema.array(
                    Schema.object(
                        {
                            name: Schema.string('The section’s name (≤60), shown as its heading.', null, 60),
                            services: Schema.array(Schema.service(), 'The services in it: keys, names, labels or app:<name>.', 500),
                            icon_url: Schema.string('Optional: a public https:// image for the group in the dashboard. null removes its icon.', null, 2048),
                        },
                        ['name', 'services'],
                    ),
                    'The sections. They show in alphabetical order of name.',
                    50,
                ),
                labels: Schema.array(
                    Schema.object(
                        {
                            service: Schema.string('A service (key, name, label or app:<name>) or a monitor (monitor:<id>).', null, 300),
                            label: Schema.string('Its name on the page (≤60). Empty: the suggested name.', null, 60),
                        },
                        ['service', 'label'],
                    ),
                    'Names on the page.',
                    500,
                ),
                hide_unlisted: Schema.boolean('Hide every service that isn’t in one of these sections (default false: they keep their settings).'),
                monitors: Schema.array(
                    Schema.string('A monitor: monitor:<id> or monitor:<name>.', null, 300),
                    'Exactly the monitors to show; the machine’s others are hidden. Leave out to keep them as they are.',
                    200,
                ),
                include_new: Schema.boolean('Show services and monitors found from now on, by default.'),
                remove_other_groups: Schema.boolean('Take this machine’s services out of the groups that aren’t among these sections, deleting groups left with nothing. Needs confirm.'),
                confirm: Schema.confirm('the machine’s name (only with remove_other_groups)'),
            },
            ['machine', 'sections'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    override idempotent(): boolean {
        return true;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const valid = await this.validate(args, {
            machine: ['required', StatusPages.reference()],
            sections: ['present', 'array', 'list', 'max:50'],
            'sections.*': ['array:name,services,icon_url'],
            'sections.*.name': ['required', 'string', 'max:60'],
            'sections.*.services': ['present', 'array', 'list', 'max:500'],
            'sections.*.services.*': ['required', 'string', 'max:300'],
            'sections.*.icon_url': ['sometimes', 'nullable', 'string', 'max:2048', 'url:https'],
            labels: ['sometimes', 'array', 'list', 'max:500'],
            'labels.*': ['array:service,label'],
            'labels.*.service': ['required', 'string', 'max:300'],
            'labels.*.label': ['present', 'nullable', 'string', 'max:60'],
            hide_unlisted: ['sometimes', 'boolean'],
            monitors: ['sometimes', 'array', 'list', 'max:200'],
            'monitors.*': ['required', 'string', 'max:300'],
            include_new: ['sometimes', 'boolean'],
            remove_other_groups: ['sometimes', 'boolean'],
            confirm: ['sometimes', 'nullable', 'string', 'max:200'],
        } as never);

        const machine = await context.machine(valid.machine);
        const page = await StatusPages.machinePage(context, machine);

        const sections = new Map<string, Section>();
        const placed = new Map<string, string>();
        const aliases: string[] = [];
        for (const [index, raw] of ((valid.sections ?? []) as Row[]).entries()) {
            const name = phpTrim(String(raw.name ?? ''));
            if (name === '') {
                throw new ToolError(`Invalid arguments: section ${index + 1} needs a name.`);
            }
            const lower = name.toLowerCase();
            if (sections.has(lower)) {
                throw new ToolError(`Two sections are called “${name}”. Give each section its own name, or put their services together.`);
            }

            const keys: string[] = [];
            for (const reference of (raw.services ?? []) as string[]) {
                if (phpTrim(reference).toLowerCase().startsWith('monitor:')) {
                    throw new ToolError(
                        `“${reference}” is a monitor. Monitors can’t go in a section: they always lead the page in their own (“Websites”, or “Endpoints” when some aren’t websites). Use \`monitors\` to choose which show.`,
                    );
                }
                const target = await StatusPages.resolve(context, machine, reference);
                if (placed.has(target.key)) {
                    throw new ToolError(`“${reference}” (${target.key}) is in two sections, “${placed.get(target.key)}” and “${name}”. A service sits in one section at most.`);
                }
                placed.set(target.key, name);
                keys.push(target.key);
                aliases.push(...target.aliases);
            }

            sections.set(lower, {
                name,
                keys,
                icon: Object.hasOwn(raw, 'icon_url') ? ((raw.icon_url as string | null) ?? false) : null,
            });
        }

        const labels = new Map<string, string | null>();
        for (const entry of (valid.labels ?? []) as Row[]) {
            const target = await StatusPages.resolve(context, machine, String(entry.service));
            if (labels.has(target.key)) {
                throw new ToolError(`“${String(entry.service)}” has two labels. Give each service one.`);
            }
            const label = phpTrim(String(entry.label ?? ''));
            labels.set(target.key, label === '' ? null : label);
        }

        let monitors: Set<string> | null = null;
        if (Object.hasOwn(valid, 'monitors')) {
            monitors = new Set();
            for (let reference of (valid.monitors ?? []) as string[]) {
                reference = phpTrim(reference);
                const target = await StatusPages.resolve(context, machine, reference.toLowerCase().startsWith('monitor:') ? reference : 'monitor:' + reference);
                monitors.add(target.key);
            }
        }

        const existing = [...(await machine.related<ServiceGroup[]>('serviceGroups'))].sort((a, b) => a.id - b.id);
        const matched = new Map<string, ServiceGroup>();
        for (const lower of sections.keys()) {
            const group = existing.find((g) => phpTrim(g.name).toLowerCase() === lower);
            if (group !== undefined) {
                matched.set(lower, group);
            }
        }
        const matchedIds = [...matched.values()].map((g) => g.id);
        // Groups belong to the workspace: the ones with services here that aren't sections. A group
        // holding only this machine's services goes; one holding more just loses this machine's.
        const others = valid.remove_other_groups ? existing.filter((g) => !matchedIds.includes(g.id) && g.servicesOn(machine.id).length > 0) : [];
        const removing = others.filter((g) => (g.services ?? []).every((member) => ServiceGroup.machineOf(member) === machine.id));
        const stripping = others.filter((g) => !removing.includes(g));
        if (others.length > 0 && phpTrim(String(valid.confirm ?? '')) !== machine.name) {
            throw new ToolError(
                'Removing the other groups (' +
                    others.map((g) => `“${g.name}”`).join(', ') +
                    `), with their icons, needs confirm set to the machine’s name, “${machine.name}”. Ask the person first: they may have made those groups themselves.`,
            );
        }

        const config: Config = await StatusPages.config(page, Object.hasOwn(valid, 'include_new') ? Boolean(valid.include_new) : null);
        const current = (key: string) => config[key] ?? { shown: Boolean(page.include_new), label: null };
        for (const key of placed.keys()) {
            config[key] = { shown: true, label: current(key).label };
        }
        if (valid.hide_unlisted ?? false) {
            for (const service of StatusPages.inventory(machine)) {
                if (!placed.has(service.key)) {
                    config[service.key] = { shown: false, label: current(service.key).label };
                }
            }
        }
        if (monitors !== null) {
            for (const id of (await Monitor.query().where('machine_id', machine.id).pluck('id')) as number[]) {
                const key = 'monitor:' + id;
                config[key] = { shown: monitors.has(key), label: current(key).label };
            }
        }
        for (const [key, label] of labels) {
            config[key] = { shown: current(key).shown, label };
        }

        const changes: Row = Object.hasOwn(valid, 'include_new') ? { include_new: Boolean(valid.include_new) } : {};
        const data = await StatusPages.validateMachinePage(context.workspace, page, StatusPages.payload(page, changes, config));

        const icons = new Map<string, UploadedFile>();
        const wanted = [...sections.entries()].filter(([, s]) => typeof s.icon === 'string');
        if (wanted.length > MAX_ICONS) {
            throw new ToolError(`At most ${MAX_ICONS} icons in one call. Set the rest in another call.`);
        }
        for (const [lower, section] of wanted) {
            const file = await new RemoteImage().fetch(section.icon as string);
            icons.set(lower, file);
            const validator = Validator.make({ icon: file }, { icon: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:2048', 'dimensions:max_width=4000,max_height=4000'] });
            if (await validator.fails()) {
                throw new ToolError(`The icon for “${section.name}” can’t be used: ` + validator.errors().all().join(' '));
            }
        }

        const before = await this.snapshot(machine.workspace_id);
        const [saved, groups] = await transaction(async (): Promise<[{ created: boolean; changed: string[] }, Map<string, ServiceGroup>]> => {
            const here = (keys: string[]) => keys.map((key) => ServiceGroup.serviceRef(machine.id, key));
            const dropped = new Set([...here(aliases), ...stripping.flatMap((g) => here(g.servicesOn(machine.id))), ...removing.map((g) => ServiceGroup.ref(g.id))]);
            if (dropped.size > 0) {
                await ServiceGroup.forget(machine.workspace_id, (member) => dropped.has(member));
            }
            for (const group of removing) {
                await group.delete();
            }
            const made = new Map<string, ServiceGroup>();
            for (const [lower, section] of sections) {
                const group = matched.get(lower) ?? new ServiceGroup();
                if (group.exists) await group.refresh();
                made.set(lower, await ServiceGroup.put(machine.workspace_id, group, section.name, here(section.keys), undefined, machine.id));
            }

            return [await StatusPages.saveMachinePage(context, machine, page, data), made];
        });

        for (const group of removing) {
            if (group.icon_path !== null && group.icon_path !== undefined) {
                await Storage.disk('public').delete(group.icon_path);
            }
        }
        for (const [lower, section] of sections) {
            if (section.icon === null) {
                continue;
            }
            const group = groups.get(lower)!;
            const previous = group.icon_path as string | null | undefined;
            const file = icons.get(lower) ?? null;
            await group.forceFill({ icon_path: file !== null ? await Storage.disk('public').putFile(ServiceGroup.iconDirectory(machine.workspace_id), file) : null }).save();
            if (previous !== null && previous !== undefined) {
                await Storage.disk('public').delete(previous);
            }
        }

        const groupsChanged = differs(before, await this.snapshot(machine.workspace_id));
        if (groupsChanged && !saved.created && saved.changed.length === 0) {
            await context.record('status_page.update', page.title || machine.name, machine);
        }

        await machine.load('statusPage', 'serviceGroups');
        page.setRelation('machine', machine);
        const report = new StatusReport(page);
        const preview = await report.toArray();

        return {
            machine: { id: machine.id, name: machine.name },
            created: saved.created,
            changed: [...new Set([...saved.changed, ...(groupsChanged ? ['sections'] : [])])],
            removedGroups: removing.map((g) => g.name),
            groupsLeftWithOtherServices: stripping.map((g) => g.name),
            sections: await StatusPages.groups(machine, report),
            page: await StatusPages.settings(page),
            preview: StatusPages.preview(preview),
            settingsUrl: context.url(`/machines/${machine.id}/settings/status`),
            notes: await this.notes(context, page, report, preview),
        };
    }

    private async notes(context: McpContext, page: StatusPage, report: StatusReport, preview: Report): Promise<string[]> {
        const notes: string[] = [];
        const named = preview.sections.map((s) => s.name).filter((n): n is string => n !== null);
        if (named.length > 0) {
            notes.push('On the page, top to bottom: ' + named.map((n) => `“${n}”`).join(', ') + '.');
        }
        const loose = (await report.services()).filter((s) => s.group === null).length;
        if (loose > 0) {
            notes.push(`${loose} shown service` + (loose === 1 ? ' is' : 's are') + ' in no section and show' + (loose === 1 ? 's' : '') + ' at the end. hide_unlisted hides them.');
        }
        const empty = (await StatusPages.groups(await page.related<Machine>('machine'), report)).filter((g) => (g.onPage as string[]).length === 0);
        if (empty.length > 0) {
            notes.push('Not on the page (nothing shown in ' + (empty.length === 1 ? 'it' : 'them') + '): ' + empty.map((g) => `“${String(g.name)}”`).join(', ') + '.');
        }
        if (!context.workspace.hasStatusPages()) {
            notes.push('Status pages come with Pro and Scale: this page can’t be published on the current plan.');
        } else if (!page.enabled) {
            notes.push('The page is switched off, so visitors don’t see this yet. update_status_page with enabled true publishes it (check with the person first).');
        }

        return notes;
    }

    private async snapshot(workspaceId: number): Promise<[number, string, unknown, unknown][]> {
        return ((await ServiceGroup.query().where('workspace_id', workspaceId).orderBy('id').get()) as ServiceGroup[]).map((g) => [g.id, g.name, g.services, g.icon_path ?? null]);
    }
}
