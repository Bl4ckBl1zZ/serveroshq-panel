/** resources/js/components/machines/settings/StatusPageSettings.vue */
import { ArrowUpRight, Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { Machine } from '@/ui/components/machines/machines';
import { useAutosaveForm } from '@/ui/components/machines/settings/autosave';
import FieldSelect from '@/ui/components/machines/settings/FieldSelect';
import type { FieldOption } from '@/ui/components/machines/settings/FieldSelect';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import EmbedOptions from '@/ui/components/status/EmbedOptions';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { SolarCopy as Copy } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import statusPageRoutes from '@/ui/routes/workspace/machines/status-page';
import statusImageRoutes from '@/ui/routes/workspace/machines/status-page/image';
import monitorsRoutes from '@/ui/routes/workspace/monitors';

export type StatusService = {
    key: string;
    name: string;
    kind: string;
    image: string | null;
    status: string;
    shown: boolean;
    quiet: boolean;
    label: string | null;
    suggested: string;
};

export type StatusMonitor = {
    key: string;
    id: number;
    name: string;
    target: string;
    status: 'pending' | 'up' | 'down';
    shown: boolean;
    quiet: boolean;
    label: string | null;
};

export type StatusPageProps = {
    exists: boolean;
    enabled: boolean;
    public: boolean;
    slug: string;
    title: string | null;
    pageTitle: string | null;
    iconUrl: string | null;
    faviconUrl: string | null;
    description: string | null;
    includeNew: boolean;
    showUptime: boolean;
    notice: string | null;
    noticeKind: 'info' | 'maintenance' | 'incident';
    url: string;
    badgeUrl: string;
    jsonUrl: string;
    subscribers: number;
    services: StatusService[];
    monitors: StatusMonitor[];
};

type Props = {
    machine: Machine;
    workspaceSlug: string;
    statusPage: StatusPageProps;
    planAllows: boolean;
    canManage: boolean;
    onBack?: () => void;
    onSaved?: () => void;
};

type Item = { key: string; shown: boolean; quiet: boolean; label: string };

type StatusForm = {
    enabled: boolean;
    public: boolean;
    slug: string;
    title: string;
    page_title: string;
    description: string;
    include_new: boolean;
    show_uptime: boolean;
    notice: string;
    notice_kind: 'info' | 'maintenance' | 'incident';
    services: Item[];
    monitors: Item[];
};

type Visibility = 'off' | 'on' | 'problems';
type ImageKind = 'icon' | 'favicon';

function blurOnEnter(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.currentTarget.blur();
}

function itemOf(entry: StatusService | StatusMonitor): Item {
    return { key: entry.key, shown: entry.shown, quiet: entry.quiet, label: entry.label ?? '' };
}

/** The form's items in the order the props list them now: kept where the key is still there, new ones from the props. */
function mergeItems(items: Item[], entries: (StatusService | StatusMonitor)[]): Item[] {
    const byKey = new Map(items.map((item) => [item.key, item]));

    return entries.map((entry) => byKey.get(entry.key) ?? itemOf(entry));
}

function visibilityOf(item: { shown: boolean; quiet: boolean }): Visibility {
    return !item.shown ? 'off' : item.quiet ? 'problems' : 'on';
}

const sectionTitle = 'text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary';
const rowLabel = 'min-w-0 flex-1 text-[13px]/5 tracking-[-0.005em] text-fg-muted';
const rowValue = 'text-[13px]/5 tracking-[-0.005em] whitespace-nowrap text-fg-secondary';

export default function StatusPageSettings({ machine, workspaceSlug, statusPage, planAllows, canManage, onBack, onSaved }: Props) {
    const upgrade = useUpgradeLink();

    const args = {
        workspace: workspaceSlug,
        machine: machine.id!,
    };

    const editable = canManage && planAllows;

    const { form, dataRef, set, setField, dirty, markSaved, inFlightRef, queuedRef } = useAutosaveForm<StatusForm>({
        enabled: statusPage.enabled,
        public: statusPage.public,
        slug: statusPage.slug,
        title: statusPage.title ?? '',
        page_title: statusPage.pageTitle ?? '',
        description: statusPage.description ?? '',
        include_new: statusPage.includeNew,
        show_uptime: statusPage.showUptime,
        notice: statusPage.notice ?? '',
        notice_kind: statusPage.noticeKind,
        services: statusPage.services.map(itemOf),
        monitors: statusPage.monitors.map(itemOf),
    });

    // Rows find their service or monitor by key, so a list that changed under the form can't pair them wrongly.
    const servicesByKey = new Map(statusPage.services.map((service) => [service.key, service]));
    const monitorsByKey = new Map(statusPage.monitors.map((monitor) => [monitor.key, monitor]));

    // A scan or a new monitor changes the lists: bring the form in line, keeping what is being edited.
    const listKeys = [...statusPage.services.map((service) => service.key), '|', ...statusPage.monitors.map((monitor) => monitor.key)].join('\n');
    useWatch(listKeys, () => {
        const clean = !dirty();
        const next = {
            ...dataRef.current,
            services: mergeItems(dataRef.current.services, statusPage.services),
            monitors: mergeItems(dataRef.current.monitors, statusPage.monitors),
        };
        set(next);
        if (clean) markSaved(next);
    });

    function save(): void {
        if (!editable || !dirty()) return;
        if (inFlightRef.current) {
            queuedRef.current = true;

            return;
        }
        const sent = JSON.parse(JSON.stringify(dataRef.current)) as StatusForm;
        inFlightRef.current = true;
        // Vue set this transform once, at setup.
        form.transform(({ monitors, services, ...rest }) => ({
            ...rest,
            services: [...services, ...monitors],
        }));
        form.put(onWorkspace(statusPageRoutes.update(args)).url, {
            preserveScroll: true,
            preserveState: true,
            onSuccess: () => {
                markSaved(sent);
                onSaved?.();
            },
            onFinish: () => {
                inFlightRef.current = false;
                if (queuedRef.current) {
                    queuedRef.current = false;
                    saveLatest.current();
                }
            },
        });
    }

    // onFinish runs after later renders: it saves with the props of the latest one.
    const saveLatest = useRef(save);
    useEffect(() => {
        saveLatest.current = save;
    });

    function setSwitch(key: 'enabled' | 'public' | 'include_new' | 'show_uptime', value: boolean): void {
        setField(key, value);
        save();
    }

    const live = statusPage.exists && statusPage.enabled;

    const host = (() => {
        try {
            return new URL(statusPage.url).host;
        } catch {
            return '';
        }
    })();

    const liveUrl = statusPage.url.replace(/[^/]+$/, form.data.slug);

    function tidySlug(): void {
        setField(
            'slug',
            dataRef.current.slug
                .toLowerCase()
                .replace(/[^a-z0-9-]+/g, '-')
                .replace(/-+/g, '-')
                .replace(/^-|-$/g, ''),
        );
        save();
    }

    const [copied, setCopied] = useState(false);

    async function copyAddress(): Promise<void> {
        try {
            await navigator.clipboard.writeText(liveUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
        } catch {}
    }

    const visibilityOptions: FieldOption<'public' | 'members'>[] = [
        {
            value: 'public',
            label: trans('Public'),
            hint: trans('Anyone with the link, no sign-in'),
        },
        {
            value: 'members',
            label: trans('Workspace only'),
            hint: trans('Only members of this workspace, signed in'),
        },
    ];

    const noticeOptions: FieldOption<'info' | 'maintenance' | 'incident'>[] = [
        { value: 'info', label: trans('Notice') },
        { value: 'maintenance', label: trans('Maintenance') },
        { value: 'incident', label: trans('Incident') },
    ];

    const showOptions: FieldOption<Visibility>[] = [
        { value: 'on', label: trans('Shown') },
        {
            value: 'problems',
            label: trans('Problems'),
            hint: trans('Only while it isn’t working'),
        },
        { value: 'off', label: trans('Hidden') },
    ];

    function updateItem(list: 'services' | 'monitors', index: number, change: Partial<Item>): void {
        set({
            ...dataRef.current,
            [list]: dataRef.current[list].map((item, i) => (i === index ? { ...item, ...change } : item)),
        });
    }

    function setVisibility(list: 'services' | 'monitors', index: number, value: Visibility): void {
        updateItem(list, index, { shown: value !== 'off', quiet: value === 'problems' });
        save();
    }

    const shownCount = form.data.services.filter((service) => service.shown).length;

    function setAll(shown: boolean): void {
        set({ ...dataRef.current, services: dataRef.current.services.map((service) => ({ ...service, shown })) });
        save();
    }

    const online = machine.connection === 'online' || machine.connection === 'degraded';

    function serviceStatus(status: string): { status: DashStatus; label: string } {
        if (!online) return { status: 'stopped', label: trans('Unknown') };
        if (status === 'running') return { status: 'live', label: trans('Up') };
        if (status === 'restarting') return { status: 'pending', label: trans('Restarting') };

        return { status: 'down', label: trans('Down') };
    }

    function monitorStatus(status: StatusMonitor['status']): { status: DashStatus; label: string } {
        if (status === 'up') return { status: 'live', label: trans('Up') };
        if (status === 'down') return { status: 'down', label: trans('Down') };

        return { status: 'stopped', label: trans('Pending') };
    }

    const monitorsUrl = onWorkspace(monitorsRoutes.index(workspaceSlug)).url;

    const iconInput = useRef<HTMLInputElement>(null);
    const faviconInput = useRef<HTMLInputElement>(null);
    const [imageBusy, setImageBusy] = useState<ImageKind | null>(null);
    const [imageError, setImageError] = useState<Partial<Record<ImageKind, string>>>({});

    function imageUrl(kind: ImageKind): string {
        return onWorkspace(statusImageRoutes.update({ ...args, kind })).url;
    }

    function upload(kind: ImageKind, event: ChangeEvent<HTMLInputElement>): void {
        const input = event.target;
        const file = input.files?.[0];
        if (!file) return;
        router.post(
            imageUrl(kind),
            { [kind]: file },
            {
                forceFormData: true,
                preserveScroll: true,
                preserveState: true,
                onStart: () => {
                    setImageBusy(kind);
                    setImageError((current) => ({ ...current, [kind]: undefined }));
                },
                onError: (bag) => setImageError((current) => ({ ...current, [kind]: bag[kind] })),
                onFinish: () => {
                    setImageBusy(null);
                    input.value = '';
                },
            },
        );
    }

    function removeImage(kind: ImageKind): void {
        router.delete(onWorkspace(statusImageRoutes.destroy({ ...args, kind })).url, {
            preserveScroll: true,
            preserveState: true,
            onStart: () => setImageBusy(kind),
            onFinish: () => setImageBusy(null),
        });
    }

    return (
        <>
            <div className="flex min-w-0 flex-1 flex-col gap-3 px-6 py-4">
                <input
                    ref={iconInput}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                    onChange={(event) => upload('icon', event)}
                />
                <input
                    ref={faviconInput}
                    type="file"
                    accept="image/png,image/x-icon,image/vnd.microsoft.icon,image/jpeg,image/webp,image/gif"
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                    onChange={(event) => upload('favicon', event)}
                />
                {!planAllows ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border-[0.5px] border-edge-strong bg-surface-card px-[18px] py-3 shadow-card">
                        <p className="text-[13px]/5 text-fg-secondary">{trans('Status pages aren’t included in this workspace’s plan.')}</p>
                        {upgrade ? <DashButton size="sm" variant="primary" href={upgrade.href} label={trans('See plans')} /> : null}
                    </div>
                ) : null}

                <DashTray panelClass="gap-1 px-[18px] pt-3 pb-1" icon="monitors-fill" title={trans('Status page')}>
                    <SettingsRow
                        label={trans('Turned on')}
                        hint={
                            live
                                ? trans('Live at :host/status/:slug', {
                                      host,
                                      slug: statusPage.slug,
                                  })
                                : trans('Off. Nobody can open it until you turn it on.')
                        }
                        error={form.errors.enabled}
                    >
                        <DashSwitch value={form.data.enabled} label={trans('Status page on')} disabled={!editable} onValueChange={(on) => setSwitch('enabled', on)} />
                    </SettingsRow>
                    <SettingsRow label={trans('Visibility')}>
                        <FieldSelect
                            value={form.data.public ? 'public' : 'members'}
                            options={visibilityOptions}
                            label={trans('Visibility')}
                            disabled={!editable}
                            onValueChange={(value) => setSwitch('public', value === 'public')}
                        />
                    </SettingsRow>
                    <SettingsRow label={trans('Address')} labelFor="status-slug" error={form.errors.slug}>
                        <div className="dash-field w-[320px] max-w-full gap-0 font-ui-mono text-[12px]/4">
                            <span className="shrink-0 truncate text-fg-faint">{host}/status/</span>
                            <input
                                id="status-slug"
                                value={form.data.slug}
                                onChange={(event) => setField('slug', event.target.value)}
                                maxLength={60}
                                spellCheck={false}
                                autoComplete="off"
                                disabled={!editable}
                                onBlur={tidySlug}
                                onKeyDown={blurOnEnter}
                            />
                            <button
                                type="button"
                                className="ml-1 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-fg-muted hover:text-fg-primary"
                                aria-label={trans('Copy the address')}
                                onClick={() => void copyAddress()}
                            >
                                {copied ? <Check className="size-3.5 text-status-live" strokeWidth={2.25} /> : <Copy className="size-3.5" strokeWidth={1.75} />}
                            </button>
                        </div>
                    </SettingsRow>
                    <SettingsRow label={trans('Name')} hint={trans('At the top of the page')} labelFor="status-title" error={form.errors.title}>
                        <div className="dash-field w-[232px] max-w-full">
                            <input
                                id="status-title"
                                value={form.data.title}
                                onChange={(event) => setField('title', event.target.value)}
                                maxLength={80}
                                placeholder={machine.name}
                                disabled={!editable}
                                onBlur={save}
                                onKeyDown={blurOnEnter}
                            />
                        </div>
                    </SettingsRow>
                    <SettingsRow label={trans('Page title')} hint={trans('In the browser tab and link previews')} labelFor="status-page-title" error={form.errors.page_title}>
                        <div className="dash-field w-[232px] max-w-full">
                            <input
                                id="status-page-title"
                                value={form.data.page_title}
                                onChange={(event) => setField('page_title', event.target.value)}
                                maxLength={120}
                                placeholder={form.data.title || machine.name}
                                disabled={!editable}
                                onBlur={save}
                                onKeyDown={blurOnEnter}
                            />
                        </div>
                    </SettingsRow>
                    <SettingsRow label={trans('Description')} hint={trans('A line under the name')} labelFor="status-description" error={form.errors.description}>
                        <div className="dash-field w-[320px] max-w-full">
                            <input
                                id="status-description"
                                value={form.data.description}
                                onChange={(event) => setField('description', event.target.value)}
                                maxLength={280}
                                placeholder={trans('Everything behind app.example.com')}
                                disabled={!editable}
                                onBlur={save}
                                onKeyDown={blurOnEnter}
                            />
                        </div>
                    </SettingsRow>
                    {(['icon', 'favicon'] as const).map((kind) => {
                        const image = kind === 'icon' ? statusPage.iconUrl : statusPage.faviconUrl;

                        return (
                            <SettingsRow
                                key={kind}
                                label={kind === 'icon' ? trans('Icon') : trans('Favicon')}
                                hint={kind === 'icon' ? trans('Beside the name. Defaults to the workspace logo.') : trans('A square PNG or ICO, up to 1 MB')}
                                error={imageError[kind]}
                            >
                                <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-[7px] border-[0.5px] border-[#d4d4d4] bg-[#f2f2f2] shadow-card dark:border-[#383838] dark:bg-[#242424]">
                                    {image ? <img src={image} alt="" className="size-full object-cover" /> : <FilledIcon name="globe-fill" size={14} className="text-fg-faint" />}
                                </span>
                                {editable ? (
                                    <>
                                        {image ? <DashButton size="sm" label={trans('Remove')} disabled={imageBusy !== null} onClick={() => removeImage(kind)} /> : null}
                                        <DashButton
                                            size="sm"
                                            label={image ? trans('Change') : trans('Upload')}
                                            loading={imageBusy === kind}
                                            onClick={() => (kind === 'icon' ? iconInput : faviconInput).current?.click()}
                                        />
                                    </>
                                ) : null}
                            </SettingsRow>
                        );
                    })}
                </DashTray>

                <DashTray panelClass="gap-1 px-[18px] pt-3 pb-1" icon="info-fill" title={trans('Notice')}>
                    <SettingsRow label={trans('Kind')} hint={trans('Shown at the top of the page until you clear it')}>
                        <FieldSelect
                            value={form.data.notice_kind}
                            options={noticeOptions}
                            label={trans('Kind of notice')}
                            disabled={!editable}
                            onValueChange={(value) => {
                                setField('notice_kind', value);
                                save();
                            }}
                        />
                    </SettingsRow>
                    <SettingsRow
                        stack
                        error={form.errors.notice}
                        labelSlot={
                            <label htmlFor="status-notice" className="sr-only">
                                {trans('Notice')}
                            </label>
                        }
                    >
                        <div className="dash-field h-auto w-full py-1.5">
                            <textarea
                                id="status-notice"
                                value={form.data.notice}
                                onChange={(event) => setField('notice', event.target.value)}
                                rows={2}
                                maxLength={500}
                                className="resize-none"
                                placeholder={trans('Database upgrade on Sunday 02:00 to 02:30 UTC.')}
                                disabled={!editable}
                                onBlur={save}
                            />
                        </div>
                    </SettingsRow>
                </DashTray>

                <DashTray panelClass="gap-1 px-[18px] pt-3 pb-1" icon="layers-fill" title={trans('On the page')}>
                    <SettingsRow label={trans('New services')} hint={trans('Anything deployed or monitored later joins the page on its own')}>
                        <DashSwitch value={form.data.include_new} label={trans('Add new services automatically')} disabled={!editable} onValueChange={(on) => setSwitch('include_new', on)} />
                    </SettingsRow>
                    <SettingsRow label={trans('Uptime history')} hint={trans('90 days of bars under each service, counted while the page is on')}>
                        <DashSwitch value={form.data.show_uptime} label={trans('Show uptime history')} disabled={!editable} onValueChange={(on) => setSwitch('show_uptime', on)} />
                    </SettingsRow>
                </DashTray>

                <DashTray
                    panelClass="gap-1 px-[18px] pt-3 pb-1"
                    icon="activity-fill"
                    title={trans('Monitors on the page')}
                    actions={
                        <Link href={monitorsUrl} className="text-[12px]/4 text-fg-muted underline underline-offset-2 hover:text-fg-secondary">
                            {trans('Manage monitors')}
                        </Link>
                    }
                >
                    {form.data.monitors.length === 0 ? (
                        <SettingsRow
                            label={trans('No monitors yet')}
                            hint={trans('Monitors checked from outside show real response times and any downtime here. Add one and set “Runs on” to :name.', { name: machine.name })}
                        />
                    ) : null}
                    {form.data.monitors.map((monitor, index) => {
                        const about = monitorsByKey.get(monitor.key);
                        if (!about) return null;

                        return (
                            <SettingsRow
                                key={monitor.key}
                                labelSlot={
                                    <>
                                        <span className={cn('truncate text-[13px]/5 tracking-[-0.005em]', monitor.shown ? 'text-fg-primary' : 'text-fg-faint')}>{about.name}</span>
                                        <span className="truncate font-ui-mono text-[11.5px]/4 text-fg-muted" title={about.target}>
                                            {about.target}
                                        </span>
                                    </>
                                }
                            >
                                <div className="dash-field hidden w-44 md:flex">
                                    <input
                                        value={monitor.label}
                                        onChange={(event) => updateItem('monitors', index, { label: event.target.value })}
                                        maxLength={60}
                                        placeholder={about.name}
                                        aria-label={trans('Name on the page for :value', {
                                            value: about.name,
                                        })}
                                        disabled={!editable || !monitor.shown}
                                        onBlur={save}
                                        onKeyDown={blurOnEnter}
                                    />
                                </div>
                                <StatusBadge {...monitorStatus(about.status)} />
                                <FieldSelect
                                    value={visibilityOf(monitor)}
                                    options={showOptions}
                                    width={120}
                                    label={trans('Show :value', {
                                        value: about.name,
                                    })}
                                    disabled={!editable}
                                    onValueChange={(value) => setVisibility('monitors', index, value)}
                                />
                            </SettingsRow>
                        );
                    })}
                </DashTray>

                <DashTray
                    panelClass="gap-1 px-[18px] pt-3 pb-1"
                    icon="package-fill"
                    title={trans('Services on the page')}
                    actions={
                        editable && form.data.services.length ? (
                            <button
                                type="button"
                                className="cursor-pointer text-[12px]/4 text-fg-muted underline underline-offset-2 hover:text-fg-secondary"
                                onClick={() => setAll(shownCount < form.data.services.length)}
                            >
                                {shownCount < form.data.services.length ? trans('Show all') : trans('Hide all')}
                            </button>
                        ) : undefined
                    }
                >
                    {form.data.services.length === 0 ? <SettingsRow label={trans('No services found yet')} hint={trans('They appear here after the machine’s next scan.')} /> : null}
                    {form.data.services.map((service, index) => {
                        const about = servicesByKey.get(service.key);
                        if (!about) return null;

                        return (
                            <SettingsRow
                                key={service.key}
                                labelSlot={
                                    <span className="flex min-w-0 items-center gap-2">
                                        <BrandLogo name={`${about.name} ${about.image ?? ''}`} />
                                        <span className={cn('truncate text-[13px]/5 tracking-[-0.005em]', service.shown ? 'text-fg-primary' : 'text-fg-faint')} title={about.name}>
                                            {about.name}
                                        </span>
                                    </span>
                                }
                            >
                                <div className="dash-field hidden w-44 md:flex">
                                    <input
                                        value={service.label}
                                        onChange={(event) => updateItem('services', index, { label: event.target.value })}
                                        maxLength={60}
                                        placeholder={about.suggested}
                                        aria-label={trans('Name on the page for :value', {
                                            value: about.name,
                                        })}
                                        disabled={!editable || !service.shown}
                                        onBlur={save}
                                        onKeyDown={blurOnEnter}
                                    />
                                </div>
                                <StatusBadge {...serviceStatus(about.status)} />
                                <FieldSelect
                                    value={visibilityOf(service)}
                                    options={showOptions}
                                    width={120}
                                    label={trans('Show :value', {
                                        value: about.name,
                                    })}
                                    disabled={!editable}
                                    onValueChange={(value) => setVisibility('services', index, value)}
                                />
                            </SettingsRow>
                        );
                    })}
                </DashTray>

                {live && statusPage.public ? (
                    <DashTray panelClass="gap-1 px-[18px] pt-3 pb-1" icon="code-fill" title={trans('Embed')}>
                        <div className="pt-1 pb-3.5">
                            <EmbedOptions url={statusPage.url} title={statusPage.title || machine.name} />
                        </div>
                    </DashTray>
                ) : null}
            </div>

            <aside className="flex w-full shrink-0 flex-col gap-[22px] border-edge-tabs p-5 max-xl:border-t-[0.5px] xl:w-[316px] xl:border-l-[0.5px]">
                <button type="button" className="flex w-fit cursor-pointer items-center gap-1.5 text-[13px]/5 tracking-[-0.005em] text-fg-secondary hover:text-fg-primary" onClick={() => onBack?.()}>
                    <FilledIcon name="chevron-right" size={14} className="rotate-180 text-fg-muted" />
                    {trans('All settings')}
                </button>
                <section className="flex flex-col gap-2.5" aria-label={trans('Status page')}>
                    <h2 className={sectionTitle}>{trans('Status page')}</h2>
                    <div className="flex items-center gap-2">
                        <span className={rowLabel}>{trans('State')}</span>
                        <span className={cn('size-1.5 shrink-0 rounded-full', live ? 'bg-status-live' : 'bg-fg-faint')} aria-hidden="true" />
                        <span className={rowValue}>{live ? trans('Live') : trans('Off')}</span>
                    </div>
                    <div className="flex items-center gap-2">
                        <span className={rowLabel}>{trans('Visibility')}</span>
                        <span className={rowValue}>{statusPage.public ? trans('Public') : trans('Workspace only')}</span>
                    </div>
                    {live && statusPage.public ? (
                        <div className="flex items-center gap-2">
                            <span className={rowLabel}>{trans('Subscribers')}</span>
                            {/* The browser's number format, like Vue's; the server may group digits differently. */}
                            <span className={rowValue} suppressHydrationWarning>
                                {statusPage.subscribers.toLocaleString()}
                            </span>
                        </div>
                    ) : null}
                    {live && statusPage.public ? <p className="text-[12px]/4 text-fg-muted">{trans('Visitors can ask for an email when something goes wrong and when it’s fixed.')}</p> : null}
                    {live ? <DashButton href={statusPage.url} external size="sm" icon={ArrowUpRight} label={trans('View page')} className="w-fit" /> : null}
                </section>
            </aside>
        </>
    );
}
