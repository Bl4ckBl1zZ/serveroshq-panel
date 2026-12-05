/** resources/js/pages/workspace/settings/StatusPage.vue */
import { ArrowDown, ArrowUp, ArrowUpRight, Check, X } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import EmbedOptions from '@/ui/components/status/EmbedOptions';
import TagChip from '@/ui/components/tags/TagChip';
import type { Tag } from '@/ui/components/tags/tags';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import AppButton from '@/ui/components/workspace/AppButton';
import ImageUploadField from '@/ui/components/workspace/ImageUploadField';
import SettingsLine from '@/ui/components/workspace/SettingsLine';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import TickBox from '@/ui/components/workspace/TickBox';
import Tile from '@/ui/components/workspace/Tile';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { licenseSettingsPath, useSelfHosted } from '@/ui/composables/useSelfHosted';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, useForm } from '@/ui/lib/inertia';
import { SolarCopy as Copy } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import monitorsRoutes from '@/ui/routes/workspace/monitors';
import statusPageRoutes from '@/ui/routes/workspace/settings/status-page';
import statusPageImageRoutes from '@/ui/routes/workspace/settings/status-page/image';
import type { Workspace } from '@/ui/types';

type Layout = {
    sections: { name: string; components: string[] }[];
    headings: Record<string, string>;
    order: number[];
};

type Props = {
    workspace: Workspace;
    canManage: boolean;
    planAllows: boolean;
    host: string;
    page: {
        exists: boolean;
        enabled: boolean;
        public: boolean;
        slug: string;
        title: string | null;
        pageTitle: string | null;
        iconUrl: string | null;
        faviconUrl: string | null;
        description: string | null;
        notice: string | null;
        noticeKind: string;
        showUptime: boolean;
        machines: number[] | null;
        tags: number[];
        newMachines: 'machine' | 'services';
        layout: Layout;
        monitors: number[];
        subscribers: number;
        live: boolean;
    };
    machines: {
        id: number;
        name: string;
        online: boolean;
        hasOwnSettings: boolean;
    }[];
    tags: Tag[];
    components: {
        key: string;
        label: string;
        machine: string;
        machineId: number;
    }[];
    monitors: {
        id: number;
        name: string;
        target: string | null;
        paused: boolean;
    }[];
};

type FormData = {
    enabled: boolean;
    public: boolean;
    slug: string;
    title: string;
    page_title: string;
    description: string;
    notice: string;
    notice_kind: string;
    show_uptime: boolean;
    every_machine: boolean;
    machines: number[];
    tags: number[];
    new_machines: 'machine' | 'services';
    monitors: number[];
    layout: Layout;
};

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

function swap<T>(list: T[], index: number, target: number): T[] {
    const next = [...list];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
}

export default function StatusPage({ workspace, canManage, planAllows, host, page, machines, tags, components, monitors }: Props) {
    const upgrade = useUpgradeLink();
    const selfHosted = useSelfHosted();

    function initialOrder(): number[] {
        const onPage = [...new Set(components.map((c) => c.machineId))];
        const saved = page.layout.order.filter((id) => onPage.includes(id));

        return [...saved, ...onPage.filter((id) => !saved.includes(id))];
    }

    const form = useForm<FormData>({
        enabled: page.enabled,
        public: page.public,
        slug: page.slug,
        title: page.title ?? '',
        page_title: page.pageTitle ?? '',
        description: page.description ?? '',
        notice: page.notice ?? '',
        notice_kind: page.noticeKind,
        show_uptime: page.showUptime,
        every_machine: page.machines === null,
        machines: page.machines ?? machines.map((m) => m.id),
        tags: page.tags,
        new_machines: page.newMachines,
        monitors: page.monitors,
        layout: {
            sections: page.layout.sections.map((section) => ({ name: section.name, components: [...section.components] })),
            headings: { ...page.layout.headings },
            order: initialOrder(),
        },
    });

    const editable = canManage && (planAllows || page.enabled);

    const monitorsHref = onWorkspace(monitorsRoutes.index(workspace.slug)).url;

    const imageArgs = (kind: 'icon' | 'favicon') => ({ workspace: workspace.slug, kind });
    const imageUrls = {
        icon: {
            upload: onWorkspace(statusPageImageRoutes.update(imageArgs('icon'))).url,
            remove: onWorkspace(statusPageImageRoutes.destroy(imageArgs('icon'))).url,
        },
        favicon: {
            upload: onWorkspace(statusPageImageRoutes.update(imageArgs('favicon'))).url,
            remove: onWorkspace(statusPageImageRoutes.destroy(imageArgs('favicon'))).url,
        },
    };

    function save(e: FormEvent): void {
        e.preventDefault();
        form.transform(({ every_machine, machines: picked, ...data }) => ({ ...data, machines: every_machine ? null : picked }) as unknown as FormData);
        form.put(onWorkspace(statusPageRoutes.update(workspace.slug)).url, {
            preserveScroll: true,
            onSuccess: () => form.setDefaults(),
        });
    }

    function pickMonitor(id: number, on: boolean): void {
        form.setData('monitors', on ? [...new Set([...form.data.monitors, id])] : form.data.monitors.filter((m) => m !== id));
    }

    function pickTag(id: number, on: boolean): void {
        form.setData('tags', on ? [...new Set([...form.data.tags, id])] : form.data.tags.filter((t) => t !== id));
    }

    function setLayout(update: (layout: Layout) => Layout): void {
        form.setData((data) => ({ ...data, layout: update(data.layout) }));
    }

    const componentByKey = new Map(components.map((c) => [c.key, c]));
    const used = new Set(form.data.layout.sections.flatMap((s) => s.components));
    const machineNames = new Map(components.map((c) => [c.machineId, c.machine]));
    const available = (() => {
        const groups = new Map<string, typeof components>();
        for (const component of components) {
            if (used.has(component.key)) continue;
            groups.set(component.machine, [...(groups.get(component.machine) ?? []), component]);
        }

        return [...groups.entries()];
    })();
    const availableOptions = available.map(([machine, list]) => ({
        label: machine,
        options: list.map((component) => ({ value: component.key, label: component.label })),
    }));

    function addSection(): void {
        setLayout((layout) => ({ ...layout, sections: [...layout.sections, { name: '', components: [] }] }));
    }

    function moveSection(index: number, by: -1 | 1): void {
        setLayout((layout) => {
            const target = index + by;
            if (target < 0 || target >= layout.sections.length) return layout;
            return { ...layout, sections: swap(layout.sections, index, target) };
        });
    }

    function removeSection(index: number): void {
        setLayout((layout) => ({ ...layout, sections: layout.sections.filter((_, i) => i !== index) }));
    }

    function renameSection(index: number, name: string): void {
        setLayout((layout) => ({ ...layout, sections: layout.sections.map((s, i) => (i === index ? { ...s, name } : s)) }));
    }

    function addComponent(index: number, key: string): void {
        if (!key) return;
        setLayout((layout) => ({ ...layout, sections: layout.sections.map((s, i) => (i === index ? { ...s, components: [...s.components, key] } : s)) }));
    }

    function removeComponent(index: number, at: number): void {
        setLayout((layout) => ({
            ...layout,
            sections: layout.sections.map((s, i) => (i === index ? { ...s, components: s.components.filter((_, j) => j !== at) } : s)),
        }));
    }

    function moveMachine(index: number, by: -1 | 1): void {
        setLayout((layout) => {
            const target = index + by;
            if (target < 0 || target >= layout.order.length) return layout;
            return { ...layout, order: swap(layout.order, index, target) };
        });
    }

    function setHeading(id: number, heading: string): void {
        setLayout((layout) => ({ ...layout, headings: { ...layout.headings, [String(id)]: heading } }));
    }

    function pick(id: number, on: boolean): void {
        form.setData('machines', on ? [...new Set([...form.data.machines, id])] : form.data.machines.filter((m) => m !== id));
    }

    // The saved address: an edited slug has no page until it is saved.
    const url = `https://${host}/status/${page.slug}`;

    function tidySlug(): void {
        form.setData(
            'slug',
            form.data.slug
                .toLowerCase()
                .replace(/[^a-z0-9-]+/g, '-')
                .replace(/-+/g, '-')
                .replace(/^-|-$/g, ''),
        );
    }

    const [copied, setCopied] = useState(false);

    async function copy(): Promise<void> {
        try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
        } catch {
            // nothing to do
        }
    }

    const noticeKinds = [
        { value: 'info', label: trans('Notice') },
        { value: 'maintenance', label: trans('Maintenance') },
        { value: 'incident', label: trans('Incident') },
    ] as const;

    const smallButton = appButtonClasses('quiet', 'sm', 'px-1.5!');

    return (
        <>
            <Head title={trans('Status page')} />

            <form className="flex flex-col gap-5" onSubmit={save}>
                {!planAllows ? (
                    <div className="ds-tile flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                        <p className="text-[13px]/5 text-(--ds-text-secondary)">
                            {selfHosted
                                ? trans('One status page for every machine needs a ServerOS license. Each machine can still have its own, from its Settings.')
                                : ` ${trans('One status page for every machine comes with Scale. On Pro, each machine can have its own, from its Settings.')} `}
                        </p>
                        {selfHosted ? (
                            <Link href={licenseSettingsPath()} className={appButtonClasses('primary', 'sm')}>
                                {trans('Add a license')}
                            </Link>
                        ) : upgrade ? (
                            <Link href={upgrade.href} className={appButtonClasses('primary', 'sm')}>
                                {` ${trans('See plans')} `}
                            </Link>
                        ) : null}
                    </div>
                ) : null}

                <Tile
                    id="fleet-status-page"
                    icon="monitors-fill"
                    title={trans('Fleet status page')}
                    padded={false}
                    footer={canManage ? <SubmitButton label={trans('Save')} busyLabel="Saving…" processing={form.processing} disabled={!editable || !form.isDirty} /> : undefined}
                >
                    <fieldset disabled={!editable} className={cn(!editable && 'opacity-60')}>
                        <legend className="sr-only">{trans('Fleet status page')}</legend>
                        <div className="ds-tile-rows">
                            <SettingsLine
                                label={trans('Status page')}
                                hint={
                                    page.live
                                        ? trans('Live at :host/status/:slug, with a section for each machine.', { host: String(host), slug: String(page.slug) })
                                        : trans('One page for your whole fleet, a section for each machine. Off until you turn it on.')
                                }
                            >
                                <div className="flex h-9 items-center gap-3">
                                    <ToggleSwitch value={form.data.enabled} onValueChange={(v) => form.setData('enabled', v)} label={trans('Fleet status page on')} />
                                    <span className="text-[13px]/5 text-(--ds-text-muted)">{form.data.enabled ? trans('On') : trans('Off')}</span>
                                    {page.live ? (
                                        <a href={url} target="_blank" rel="noopener" className="ml-1 flex items-center gap-1 text-[13px]/5 font-medium text-(--ds-blue) hover:underline">
                                            {' ' + trans('Open')}
                                            <ArrowUpRight className="size-3.5" strokeWidth={2} />
                                        </a>
                                    ) : null}
                                </div>
                                <InputError message={form.errors.enabled} />
                            </SettingsLine>

                            <SettingsLine
                                label={trans('Visibility')}
                                hint={form.data.public ? trans('Anyone with the link, no sign-in.') : trans('Only members of this workspace, signed in.')}
                            >
                                <div className="ds-segments w-fit" role="group" aria-label={trans('Visibility')}>
                                    <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={form.data.public} onClick={() => form.setData('public', true)}>
                                        {` ${trans('Public')} `}
                                    </button>
                                    <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={!form.data.public} onClick={() => form.setData('public', false)}>
                                        {` ${trans('Workspace only')} `}
                                    </button>
                                </div>
                            </SettingsLine>

                            <SettingsLine label={trans('Address')} inputId="fleet-slug">
                                <div className="flex max-w-xl items-center gap-2">
                                    <div className="flex h-9 min-w-0 grow items-center overflow-hidden rounded-md border border-input bg-(--ds-field) focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
                                        <span className="shrink-0 pl-3 font-ui-mono text-[13px] text-(--ds-text-faint)">{trans(':host/status/', { host })}</span>
                                        <input
                                            id="fleet-slug"
                                            value={form.data.slug}
                                            onChange={(e) => form.setData('slug', e.target.value)}
                                            className="h-full min-w-0 grow bg-transparent pr-3 font-ui-mono text-[13px] text-(--ds-text) outline-none"
                                            maxLength={60}
                                            spellCheck="false"
                                            autoComplete="off"
                                            onBlur={tidySlug}
                                        />
                                    </div>
                                    <AppButton size="sm" variant="quiet" aria-label={trans('Copy the address')} onClick={() => void copy()}>
                                        {copied ? <Check className="mi-pop size-3.5 text-(--ds-green)" strokeWidth={2.25} /> : <Copy className="mi-copy size-3.5" strokeWidth={1.75} />}
                                    </AppButton>
                                </div>
                                <InputError message={form.errors.slug} />
                            </SettingsLine>

                            <SettingsLine label={trans('Name')} hint={trans('At the top of the page. Defaults to :name.', { name: String(workspace.name) })} inputId="fleet-title">
                                <Input
                                    id="fleet-title"
                                    value={form.data.title}
                                    onChange={(e) => form.setData('title', e.target.value)}
                                    maxLength={80}
                                    className="max-w-md"
                                    placeholder={workspace.name}
                                />
                                <InputError message={form.errors.title} />
                            </SettingsLine>

                            <SettingsLine label={trans('Page title')} hint={trans('In the browser tab and link previews. Defaults to the name.')} inputId="fleet-page-title">
                                <Input
                                    id="fleet-page-title"
                                    value={form.data.page_title}
                                    onChange={(e) => form.setData('page_title', e.target.value)}
                                    maxLength={120}
                                    className="max-w-md"
                                    placeholder={form.data.title || workspace.name}
                                />
                                <InputError message={form.errors.page_title} />
                            </SettingsLine>

                            <SettingsLine label={trans('Icon')} hint={trans('Beside the name. Defaults to the workspace logo.')}>
                                <ImageUploadField
                                    field="icon"
                                    label={trans('Icon')}
                                    hideLabel
                                    preserveState
                                    maxSize="2 MB"
                                    imageUrl={page.iconUrl}
                                    fallback={(form.data.title || workspace.name).charAt(0).toUpperCase()}
                                    uploadUrl={imageUrls.icon.upload}
                                    removeUrl={imageUrls.icon.remove}
                                    disabled={!editable}
                                />
                            </SettingsLine>

                            <SettingsLine label={trans('Favicon')} hint={trans('The little picture in the browser tab.')}>
                                <ImageUploadField
                                    field="favicon"
                                    label={trans('Favicon')}
                                    hideLabel
                                    preserveState
                                    accept="image/png,image/x-icon,image/vnd.microsoft.icon,image/jpeg,image/webp,image/gif"
                                    hint={trans('A square PNG or ICO, up to 1 MB. 64 by 64 or bigger looks sharpest.')}
                                    imageUrl={page.faviconUrl}
                                    fallback=""
                                    uploadUrl={imageUrls.favicon.upload}
                                    removeUrl={imageUrls.favicon.remove}
                                    disabled={!editable}
                                />
                            </SettingsLine>

                            <SettingsLine label={trans('Description')} hint={trans('A line under the name.')} inputId="fleet-description">
                                <Input
                                    id="fleet-description"
                                    value={form.data.description}
                                    onChange={(e) => form.setData('description', e.target.value)}
                                    maxLength={280}
                                    className="max-w-xl"
                                    placeholder={trans('Everything we run, in one place')}
                                />
                                <InputError message={form.errors.description} />
                            </SettingsLine>

                            <SettingsLine label={trans('Notice')} hint={trans('Shown at the top of the page until you clear it.')} inputId="fleet-notice">
                                <div className="ds-segments w-fit" role="group" aria-label={trans('Kind of notice')}>
                                    {noticeKinds.map((kind) => (
                                        <button
                                            key={kind.value}
                                            type="button"
                                            className={cn('cursor-pointer', focusRing)}
                                            aria-pressed={form.data.notice_kind === kind.value}
                                            onClick={() => form.setData('notice_kind', kind.value)}
                                        >
                                            {kind.label}
                                        </button>
                                    ))}
                                </div>
                                <textarea
                                    id="fleet-notice"
                                    value={form.data.notice}
                                    onChange={(e) => form.setData('notice', e.target.value)}
                                    rows={2}
                                    maxLength={500}
                                    className="mt-2 w-full max-w-xl rounded-md border border-input bg-(--ds-field) px-3 py-2 text-[13px]/5 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) focus:border-ring focus:ring-[3px] focus:ring-ring/50"
                                    placeholder="Nothing to say right now."
                                />
                                <InputError message={form.errors.notice} />
                            </SettingsLine>

                            <SettingsLine label={trans('Uptime history')} hint={trans('90 days of uptime bars for each service.')}>
                                <div className="flex h-9 items-center gap-3">
                                    <ToggleSwitch value={form.data.show_uptime} onValueChange={(v) => form.setData('show_uptime', v)} label={trans('Show uptime history')} />
                                </div>
                            </SettingsLine>

                            <SettingsLine
                                label={trans('Machines')}
                                hint={trans('Which services each one shows is set on its own status page, in the machine’s Settings. It doesn’t need to be turned on.')}
                            >
                                <label className="flex cursor-pointer items-center gap-2.5 text-[13px]/5 select-none">
                                    <TickBox value={form.data.every_machine} onValueChange={(v) => form.setData('every_machine', v)} />
                                    {trans('Every machine, including ones connected later') + ' '}
                                </label>
                                <div className="mt-3 flex flex-wrap items-center gap-2.5">
                                    <span className="text-[13px]/5 text-(--ds-text-muted)">{trans('A machine with no page of its own shows as')}</span>
                                    <div className="ds-segments" role="group" aria-label={trans('A machine with no page of its own shows as')}>
                                        <button
                                            type="button"
                                            className={cn('cursor-pointer px-2.5! py-1! text-[13px]!', focusRing)}
                                            aria-pressed={form.data.new_machines === 'machine'}
                                            onClick={() => form.setData('new_machines', 'machine')}
                                        >
                                            {trans('One row')}
                                        </button>
                                        <button
                                            type="button"
                                            className={cn('cursor-pointer px-2.5! py-1! text-[13px]!', focusRing)}
                                            aria-pressed={form.data.new_machines === 'services'}
                                            onClick={() => form.setData('new_machines', 'services')}
                                        >
                                            {trans('Its running services')}
                                        </button>
                                    </div>
                                </div>
                                {!form.data.every_machine && tags.length ? (
                                    <div className="mt-3 max-w-xl">
                                        <p className="mb-1.5 text-[13px]/5 text-(--ds-text-muted)">{trans('And machines with these tags, including ones tagged later:')}</p>
                                        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                                            {tags.map((tag) => (
                                                <label key={tag.id} className="flex cursor-pointer items-center gap-2 text-[13px]/5 select-none">
                                                    <TickBox value={form.data.tags.includes(tag.id)} onValueChange={(on) => pickTag(tag.id, on)} />
                                                    <TagChip name={tag.name} color={tag.color} size="sm" />
                                                </label>
                                            ))}
                                        </div>
                                    </div>
                                ) : null}
                                {!form.data.every_machine ? (
                                    <ul className="mt-3 max-w-xl divide-y divide-(--ds-divider) overflow-hidden rounded-[10px] border border-(--ds-border)">
                                        {machines.map((machine) => (
                                            <li key={machine.id}>
                                                <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2 text-[13px]/5 hover:bg-(--ds-row-hover)">
                                                    <TickBox value={form.data.machines.includes(machine.id)} onValueChange={(on) => pick(machine.id, on)} />
                                                    <span className={cn('size-1.5 shrink-0 rounded-full', machine.online ? 'bg-(--ds-green)' : 'bg-(--ds-text-faint)')} aria-hidden="true" />
                                                    <span className="grow truncate font-medium">{machine.name}</span>
                                                    <Link
                                                        href={workspacePath(`/machines/${machine.id}/settings/status`)}
                                                        className="shrink-0 text-xs text-(--ds-text-muted) hover:text-(--ds-text) hover:underline"
                                                        onClick={(e) => e.stopPropagation()}
                                                    >
                                                        {machine.hasOwnSettings ? trans('Pick services') : form.data.new_machines === 'services' ? trans('Running services') : trans('One row')}
                                                    </Link>
                                                </label>
                                            </li>
                                        ))}
                                        {machines.length === 0 ? <li className="px-3.5 py-3 text-[13px]/5 text-(--ds-text-muted)">{` ${trans('No machines connected yet.')} `}</li> : null}
                                    </ul>
                                ) : null}
                                <InputError message={form.errors.machines} />
                            </SettingsLine>

                            <SettingsLine
                                label={trans('Layout')}
                                hint={trans(
                                    'Sections of your own come first and can take services from any machine, like Game nodes · London. The rest show under their machine, with the heading and order you give.',
                                )}
                            >
                                {!page.exists ? (
                                    <p className="text-[13px]/5 text-(--ds-text-muted)">{trans('Save the page first, then arrange it here.')}</p>
                                ) : (
                                    <div className="flex max-w-xl flex-col gap-4">
                                        {form.data.layout.sections.map((section, index) => (
                                            <div key={index} className="flex flex-col gap-2.5 rounded-[10px] border border-(--ds-border) p-3">
                                                <div className="flex items-center gap-2">
                                                    <Input
                                                        value={section.name}
                                                        onChange={(e) => renameSection(index, e.target.value)}
                                                        maxLength={60}
                                                        className="h-8 grow text-[13px]"
                                                        placeholder={trans('Section name')}
                                                        aria-label={trans('Section name')}
                                                    />
                                                    <button type="button" className={smallButton} aria-label={trans('Move up')} disabled={index === 0} onClick={() => moveSection(index, -1)}>
                                                        <ArrowUp className="size-3.5" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={smallButton}
                                                        aria-label={trans('Move down')}
                                                        disabled={index === form.data.layout.sections.length - 1}
                                                        onClick={() => moveSection(index, 1)}
                                                    >
                                                        <ArrowDown className="size-3.5" />
                                                    </button>
                                                    <button type="button" className={smallButton} aria-label={trans('Remove section')} onClick={() => removeSection(index)}>
                                                        <X className="size-3.5" />
                                                    </button>
                                                </div>
                                                <div className="flex flex-wrap gap-1.5">
                                                    {section.components.map((key, at) => (
                                                        <span key={key} className="inline-flex items-center gap-1 rounded-md bg-(--ds-hover) py-0.5 pr-1 pl-2 text-[12.5px]/5">
                                                            {componentByKey.get(key)?.label ?? key}
                                                            <span className="text-(--ds-text-faint)">· {componentByKey.get(key)?.machine}</span>
                                                            <button
                                                                type="button"
                                                                className="flex size-4 cursor-pointer items-center justify-center rounded text-(--ds-text-faint) hover:text-(--ds-text)"
                                                                aria-label={trans('Remove')}
                                                                onClick={() => removeComponent(index, at)}
                                                            >
                                                                <X className="size-3" />
                                                            </button>
                                                        </span>
                                                    ))}
                                                    <SelectMenu<string>
                                                        key={section.components.length}
                                                        value=""
                                                        options={availableOptions}
                                                        placeholder={trans('Add…')}
                                                        className="h-7 rounded-md border border-(--ds-border) bg-(--ds-field) px-2 text-[12.5px]/5 text-(--ds-text-muted)"
                                                        aria-label={trans('Add to this section')}
                                                        onValueChange={(key) => addComponent(index, key)}
                                                    />
                                                </div>
                                            </div>
                                        ))}
                                        <div>
                                            <AppButton size="sm" onClick={addSection}>
                                                {trans('Add a section')}
                                            </AppButton>
                                        </div>

                                        {form.data.layout.order.length ? <p className="-mb-2 text-[13px]/5 text-(--ds-text-muted)">{trans('Machines: their headings and order')}</p> : null}
                                        {form.data.layout.order.length ? (
                                            <ul className="divide-y divide-(--ds-divider) overflow-hidden rounded-[10px] border border-(--ds-border)">
                                                {form.data.layout.order.map((id, index) => (
                                                    <li key={id} className="flex items-center gap-2 px-3 py-2">
                                                        <Input
                                                            value={form.data.layout.headings[String(id)] ?? ''}
                                                            onChange={(e) => setHeading(id, e.target.value)}
                                                            maxLength={60}
                                                            className="h-8 grow text-[13px]"
                                                            placeholder={machineNames.get(id)}
                                                            aria-label={trans('Heading for :name', { name: String(machineNames.get(id) ?? '') })}
                                                        />
                                                        <button type="button" className={smallButton} aria-label={trans('Move up')} disabled={index === 0} onClick={() => moveMachine(index, -1)}>
                                                            <ArrowUp className="size-3.5" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className={smallButton}
                                                            aria-label={trans('Move down')}
                                                            disabled={index === form.data.layout.order.length - 1}
                                                            onClick={() => moveMachine(index, 1)}
                                                        >
                                                            <ArrowDown className="size-3.5" />
                                                        </button>
                                                    </li>
                                                ))}
                                            </ul>
                                        ) : null}
                                        <InputError message={(form.errors as Record<string, string | undefined>).layout} />
                                    </div>
                                )}
                            </SettingsLine>

                            <SettingsLine
                                label={trans('Websites')}
                                hint={trans('Uptime monitors that aren’t on a machine, like a site hosted somewhere else. They show first, with their own uptime.')}
                            >
                                {monitors.length ? (
                                    <ul className="max-w-xl divide-y divide-(--ds-divider) overflow-hidden rounded-[10px] border border-(--ds-border)">
                                        {monitors.map((monitor) => (
                                            <li key={monitor.id}>
                                                <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2 text-[13px]/5 hover:bg-(--ds-row-hover)">
                                                    <TickBox value={form.data.monitors.includes(monitor.id)} onValueChange={(on) => pickMonitor(monitor.id, on)} />
                                                    <span className="grow truncate font-medium">{monitor.name}</span>
                                                    <span className="shrink-0 truncate text-xs text-(--ds-text-muted)">{monitor.paused ? trans('Paused') : monitor.target}</span>
                                                </label>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="text-[13px]/5 text-(--ds-text-muted)">
                                        {' '}
                                        {trans('No uptime monitors outside a machine yet.')}{' '}
                                        <Link href={monitorsHref} className="text-(--ds-text) underline-offset-2 hover:underline">
                                            {trans('Add one')}
                                        </Link>
                                    </p>
                                )}
                                <InputError message={form.errors.monitors} />
                            </SettingsLine>

                            {page.live && page.public ? (
                                <SettingsLine
                                    label={trans('Subscribers')}
                                    hint={trans('Visitors can ask for an email when something goes wrong and when it’s fixed, from Get updates on the page.')}
                                >
                                    <p className="text-[13px]/5">
                                        {page.subscribers === 1 ? trans('1 person gets email updates') : trans(':count people get email updates', { count: String(page.subscribers) })}
                                    </p>
                                </SettingsLine>
                            ) : null}

                            {page.live && page.public ? (
                                <SettingsLine label={trans('Embed')} hint={trans('Show it on your own site as a widget, put a live badge in a README, or read the same status as JSON.')}>
                                    <EmbedOptions url={`https://${host}/status/${page.slug}`} title={page.title || workspace.name} />
                                </SettingsLine>
                            ) : null}
                        </div>
                    </fieldset>
                </Tile>
            </form>
        </>
    );
}
