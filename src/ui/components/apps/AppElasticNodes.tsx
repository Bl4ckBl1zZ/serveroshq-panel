/** resources/js/components/apps/AppElasticNodes.vue */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { fieldErrors, sendJson } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuOption } from '@/ui/components/ui/select';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useMediaQuery, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import elasticRoutes from '@/ui/routes/workspace/apps/scaling/elastic';

export type ElasticNodeState = 'provisioning' | 'joining_network' | 'ready' | 'draining' | 'terminating' | 'terminated' | 'failed';

export type ElasticNode = {
    id: number;
    name: string;
    serverId: string;
    machineId: number | null;
    provider: string;
    location: string;
    serverType: string;
    hourlyCost: number | null;
    currency: string | null;
    state: ElasticNodeState | string;
    error: string | null;
    copies: number;
    address: string | null;
    idleSince: string | null;
    readyAt: string | null;
    createdAt: string | null;
};

/** ElasticNodes::props() */
export type ElasticProps = {
    enabled: boolean;
    inProject: boolean;
    setting: {
        enabled: boolean;
        integrationId: number | null;
        location: string | null;
        serverType: string | null;
        image: string | null;
        minNodes: number;
        maxNodes: number;
        idleMinutes: number;
        hourlyCap: number | null;
    };
    accounts: {
        id: number;
        provider: string;
        providerName: string;
        label: string;
    }[];
    activeHourly: number | null;
    currency: string | null;
    // ElasticNodes::paused(): automatic workers stopped after this many
    // failed in a row (ElasticNodes::FAILURES_BEFORE_PAUSE).
    paused: boolean;
    failuresBeforePause: number;
    nodes: ElasticNode[];
};

/** ElasticNodes::options() */
type ElasticOptions = {
    locations: { name: string; city: string; country: string }[];
    types: {
        name: string;
        label: string;
        cores: number;
        memoryGb: number;
        diskGb: number;
        architecture: string;
        locations: string[];
        prices: Record<string, { monthly: number; hourly: number }>;
    }[];
    images: { id: string; name: string; architecture: string }[];
    currency: string;
};

type Setting = ElasticProps['setting'];

/** A number field: blank ('') is what an emptied one gives. */
type NumberField = number | '';

type Form = {
    on: boolean;
    integrationId: number | null;
    location: string;
    serverType: string;
    image: string;
    minNodes: NumberField;
    maxNodes: NumberField;
    idleMinutes: NumberField;
    // Blank is no cap.
    hourlyCap: NumberField;
};

type Props = {
    service: string;
    /** The workspace the routes are on (the Vue component built its URLs from the page's path). */
    workspaceSlug: string;
    machineId: number;
    canManage: boolean;
    online: boolean;
    elastic: ElasticProps;
    onUpdated?: (scaling: Record<string, unknown>) => void;
};

// ElasticNodes::MAX_NODES, MIN_IDLE_MINUTES and MAX_IDLE_MINUTES.
const MAX_NODES = 20;
const MIN_IDLE = 5;
const MAX_IDLE = 1440;

// States a worker still costs money in.
const ACTIVE = ['provisioning', 'joining_network', 'ready', 'draining', 'cleanup_pending', 'terminating'];
// States a worker can be removed by hand from.
const REMOVABLE = ['provisioning', 'joining_network', 'ready', 'failed'];

const optional = (value: NumberField): number | null => (value === '' || Number.isNaN(value) ? null : value);

/** v-model.number: a number when the text parses as one, '' when emptied. */
function numberField(value: string): NumberField {
    if (value.trim() === '') return '';
    const parsed = parseFloat(value);

    return Number.isNaN(parsed) ? '' : parsed;
}

function formOf(s: Setting): Form {
    return {
        on: s.enabled,
        integrationId: s.integrationId,
        location: s.location ?? '',
        serverType: s.serverType ?? '',
        image: s.image ?? '',
        minNodes: s.minNodes,
        maxNodes: s.maxNodes,
        idleMinutes: s.idleMinutes,
        hourlyCap: s.hourlyCap ?? '',
    };
}

function isDirtyAgainst(form: Form, s: Setting): boolean {
    return (
        form.on !== s.enabled ||
        form.integrationId !== s.integrationId ||
        (form.location.trim() || null) !== s.location ||
        (form.serverType.trim() || null) !== s.serverType ||
        (form.image.trim() || null) !== s.image ||
        optional(form.minNodes) !== s.minNodes ||
        optional(form.maxNodes) !== s.maxNodes ||
        optional(form.idleMinutes) !== s.idleMinutes ||
        optional(form.hourlyCap) !== s.hourlyCap
    );
}

function money(amount: number, code: string | null): string {
    const digits = amount !== 0 && Math.abs(amount) < 1 ? 4 : 2;
    if (code) {
        try {
            return new Intl.NumberFormat(undefined, {
                style: 'currency',
                currency: code,
                minimumFractionDigits: 2,
                maximumFractionDigits: digits,
            }).format(amount);
        } catch {
            // Not an ISO code: show it after the number.
        }
    }
    const number = new Intl.NumberFormat(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: digits,
    }).format(amount);

    return code ? `${number} ${code}` : number;
}

function perHour(amount: number, code: string | null): string {
    return trans(':price an hour', { price: money(amount, code) });
}

function hourlyIn(type: ElasticOptions['types'][number], where: string): number | null {
    const price = where ? type.prices?.[where] : undefined;

    return price && Number.isFinite(Number(price.hourly)) ? Number(price.hourly) : null;
}

function nodeStatus(node: ElasticNode): { status: DashStatus; label: string } {
    switch (node.state) {
        case 'provisioning':
            return { status: 'deploying', label: trans('Starting') };
        case 'joining_network':
            return { status: 'deploying', label: trans('Joining network') };
        case 'ready':
            return { status: 'live', label: trans('Ready') };
        case 'draining':
            return { status: 'deploying', label: trans('Draining') };
        case 'cleanup_pending':
        case 'terminating':
            return { status: 'deploying', label: trans('Removing') };
        case 'failed':
            return { status: 'down', label: trans('Failed') };
        default:
            return { status: 'stopped', label: trans('Removed') };
    }
}

function copies(n: number): string {
    return n === 1 ? trans('1 copy') : trans(':count copies', { count: String(n) });
}

const select = 'h-[30px] w-[220px] rounded-[7px] border-[0.5px] border-edge-card bg-surface-field pr-[9px] pl-2.5 text-[13px]/5 text-fg-primary shadow-field';

export default function AppElasticNodes({ service, workspaceSlug, machineId, canManage, online, elastic, onUpdated }: Props) {
    const narrow = useMediaQuery('(max-width: 639px)');

    const [form, setForm] = useState<Form>(() => formOf(elastic.setting));
    const [saving, setSaving] = useState(false);
    const [provisioning, setProvisioning] = useState(false);
    const [removing, setRemoving] = useState<number | null>(null);
    const [confirming, setConfirming] = useState<number | null>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [options, setOptions] = useState<ElasticOptions | null>(null);
    const [optionsLoading, setOptionsLoading] = useState(false);
    const [optionsError, setOptionsError] = useState<string | null>(null);
    // What the form was last filled from.
    const baseline = useRef<Setting>({ ...elastic.setting });
    // Counts option loads, so an answer for an earlier account is dropped.
    const optionLoads = useRef(0);
    // The account the options last loaded were asked for.
    const optionsFor = useRef<number | null | undefined>(undefined);

    function patch(change: Partial<Form>): void {
        setForm((was) => ({ ...was, ...change }));
    }

    function fill(e: ElasticProps): void {
        baseline.current = { ...e.setting };
        setForm(formOf(e.setting));
    }

    // A form nobody has touched follows what's saved (comparing against prior baseline, not incoming props).
    useWatch(elastic, (next) => {
        if (!isDirtyAgainst(form, baseline.current)) fill(next);
        else baseline.current = { ...next.setting };
    });

    const args = { workspace: workspaceSlug, machine: machineId, service };

    async function loadOptions(id: number | null): Promise<void> {
        const load = ++optionLoads.current;
        optionsFor.current = id;
        setOptions(null);
        setOptionsError(null);
        // Asking the provider is for people who can change the settings.
        if (id === null || !elastic.enabled || !canManage) {
            setOptionsLoading(false);

            return;
        }
        setOptionsLoading(true);
        try {
            const answer = await sendJson(onWorkspace(elasticRoutes.options({ ...args, integration: id })).url, 'GET');
            if (load !== optionLoads.current) return;
            if (!answer.ok) {
                setOptionsError(typeof answer.body.error === 'string' ? answer.body.error : describe(answer.status, answer.body));

                return;
            }
            setOptions(answer.body as unknown as ElasticOptions);
        } catch (cause) {
            if (load === optionLoads.current) setOptionsError(errorMessage(cause));
        } finally {
            if (load === optionLoads.current) setOptionsLoading(false);
        }
    }

    // The account's regions, sizes and images, once the form is open on one.
    const startOptions = useEffectEvent((id: number | null, open: boolean) => {
        if (!open) return;
        if (optionsFor.current === id && options) return;
        void loadOptions(id);
    });

    useEffect(() => {
        const t = setTimeout(() => startOptions(form.integrationId, form.on), 0);

        return () => clearTimeout(t);
    }, [form.integrationId, form.on]);

    const dirty = isDirtyAgainst(form, elastic.setting);

    const locked = !canManage || saving || !elastic.enabled;

    const account = elastic.accounts.find((a) => a.id === form.integrationId) ?? null;
    const accountOptions: SelectMenuOption<number>[] = elastic.accounts.map((a) => ({
        value: a.id,
        label: a.label,
        hint: a.providerName,
    }));

    const currency = options?.currency ?? elastic.currency ?? null;

    const locationOptions: SelectMenuOption<string>[] = (options?.locations ?? []).map((l) => ({
        value: l.name,
        label: [l.city, l.country].filter(Boolean).join(', ') || l.name,
        hint: l.name,
    }));

    // Sizes offered where the workers start, cheapest first.
    const where = form.location.trim();
    const types = (() => {
        const all = options?.types ?? [];
        const here = where ? all.filter((t) => !t.locations?.length || t.locations.includes(where)) : all;

        return [...here].sort((a, b) => {
            const pa = hourlyIn(a, where);
            const pb = hourlyIn(b, where);
            if (pa === null && pb === null) return a.name.localeCompare(b.name);
            if (pa === null) return 1;
            if (pb === null) return -1;

            return pa - pb;
        });
    })();

    const typeOptions: SelectMenuOption<string>[] = types.map((t) => {
        const hourly = hourlyIn(t, where);
        const spec = trans(':cores cores, :memory GB', {
            cores: String(t.cores),
            memory: String(t.memoryGb),
        });

        return {
            value: t.name,
            label: t.label && t.label !== t.name ? `${t.name} (${t.label})` : t.name,
            hint: hourly === null ? spec : `${spec}, ${perHour(hourly, currency)}`,
        };
    });

    const typeNamed = (name: string) => options?.types.find((t) => t.name === name) ?? null;
    const chosenType = typeNamed(form.serverType);
    const chosenHourly = chosenType ? hourlyIn(chosenType, where) : null;

    const imageOptions: SelectMenuOption<string>[] = (() => {
        const arch = chosenType?.architecture;
        const images = (options?.images ?? []).filter((i) => !arch || !i.architecture || i.architecture === arch);

        return [{ value: '', label: trans('Automatic (Ubuntu)') }, ...images.map((i) => ({ value: i.id, label: i.name, hint: i.id }))];
    })();

    // Lists to pick from when the account answered, text fields when it didn't.
    const listed = !!options && !optionsLoading && !optionsError;

    function pickAccount(value: number | string | null): void {
        const next = value === null || value === '' ? null : Number(value);
        if (next === form.integrationId) return;
        // Regions, sizes and images belong to one provider.
        patch({ integrationId: next, location: '', serverType: '', image: '' });
    }

    function pickLocation(value: string | number | null): void {
        const location = value === null ? '' : String(value);
        // A size not sold in the new region doesn't carry over.
        const type = chosenType;
        const dropType = !!type && !!type.locations?.length && !type.locations.includes(location);
        patch({ location, ...(dropType ? { serverType: '' } : {}) });
    }

    function pickType(value: string | number | null): void {
        const serverType = value === null ? '' : String(value);
        // An image for another architecture doesn't carry over.
        const arch = typeNamed(serverType)?.architecture;
        const picked = options?.images.find((i) => i.id === form.image);
        const dropImage = !!arch && !!picked?.architecture && picked.architecture !== arch;
        patch({ serverType, ...(dropImage ? { image: '' } : {}) });
    }

    function pickImage(value: string | number | null): void {
        patch({ image: value === null ? '' : String(value) });
    }

    const active = elastic.nodes.filter((n) => ACTIVE.includes(n.state));

    const canAdd = canManage && elastic.enabled && elastic.setting.enabled && elastic.inProject;

    async function save(): Promise<void> {
        if (saving) return;
        setSaving(true);
        setErrors({});
        try {
            const answer = await sendJson(onWorkspace(elasticRoutes.update(args)).url, 'PUT', {
                enabled: form.on,
                integration_id: form.integrationId,
                location: form.location.trim() || null,
                server_type: form.serverType.trim() || null,
                image: form.image.trim() || null,
                min_nodes: optional(form.minNodes),
                max_nodes: optional(form.maxNodes),
                idle_minutes: optional(form.idleMinutes),
                hourly_cap: optional(form.hourlyCap),
            });
            if (answer.ok) {
                const saved = answer.body.elastic as ElasticProps | undefined;
                if (saved) fill(saved);
                onUpdated?.(answer.body);
                toast.success(trans('Cloud workers saved.'));

                return;
            }
            if (answer.status === 422) {
                setErrors(fieldErrors(answer.body));

                return;
            }
            toast.error(describe(answer.status, answer.body));
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setSaving(false);
        }
    }

    async function provision(): Promise<void> {
        if (provisioning) return;
        setProvisioning(true);
        try {
            const answer = await sendJson(onWorkspace(elasticRoutes.provision(args)).url, 'POST');
            if (answer.ok) {
                onUpdated?.(answer.body);
                toast.success(trans('Starting a cloud worker.'));

                return;
            }
            const field = fieldErrors(answer.body);
            toast.error(field.elastic ?? Object.values(field)[0] ?? describe(answer.status, answer.body));
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setProvisioning(false);
        }
    }

    async function remove(node: ElasticNode): Promise<void> {
        if (removing !== null) return;
        if (confirming !== node.id) {
            setConfirming(node.id);

            return;
        }
        setRemoving(node.id);
        try {
            const answer = await sendJson(onWorkspace(elasticRoutes.terminate({ ...args, elasticNode: node.id })).url, 'DELETE');
            if (answer.ok) {
                onUpdated?.(answer.body);
                toast.success(trans('Removing :name.', { name: node.name }));

                return;
            }
            toast.error(describe(answer.status, answer.body));
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setRemoving(null);
            setConfirming(null);
        }
    }

    const actions = (
        <>
            {active.length ? (
                <span className="rounded-[5px] border-[0.5px] border-edge-row bg-surface-well px-1.5 text-[11px]/4 text-fg-secondary">
                    {active.length === 1
                        ? trans('1 running')
                        : trans(':count running', {
                              count: String(active.length),
                          })}
                </span>
            ) : null}
            {elastic.activeHourly !== null ? (
                <span className="font-ui-mono text-[12px]/4 text-fg-muted" title={trans('Estimated spend for running workers')}>
                    {perHour(elastic.activeHourly, elastic.currency)}
                </span>
            ) : null}
        </>
    );

    return (
        <DashTray icon="server" title={trans('Cloud workers')} actions={actions}>
            <div className="flex flex-col px-[18px] pt-1 pb-1">
                {!elastic.enabled ? (
                    <p className="border-b-[0.5px] border-edge-tabs pt-1 pb-2.5 text-[12.5px]/[18px] text-fg-secondary">{trans('Elastic cloud scaling isn’t enabled on this workspace.')}</p>
                ) : !elastic.inProject ? (
                    <p className="border-b-[0.5px] border-edge-tabs pt-1 pb-2.5 text-[12.5px]/[18px] text-fg-secondary">
                        {trans('Cloud workers join the app’s project network. Add :app to a project to use them.', { app: service })}
                    </p>
                ) : null}
                {elastic.paused && elastic.setting.enabled ? (
                    <p className="border-b-[0.5px] border-edge-tabs py-2.5 text-[12.5px]/[18px] text-status-pending">
                        {trans('New cloud workers are paused: the last :count failed to come up. Add one by hand or save the settings to try again.', {
                            count: String(elastic.failuresBeforePause),
                        })}
                    </p>
                ) : null}
                {errors.elastic ? <p className="border-b-[0.5px] border-edge-tabs py-2.5 text-[12.5px]/[18px] text-status-down">{errors.elastic}</p> : null}

                <SettingsRow label={trans('Cloud workers')} hint={trans('New servers join the project network and take copies. Idle ones are deleted.')} error={errors.enabled} stack={true}>
                    <label className="flex items-center gap-2 text-[12.5px]/[18px] text-fg-primary">
                        <input type="checkbox" checked={form.on} onChange={(event) => patch({ on: event.target.checked })} disabled={locked || (!elastic.inProject && !form.on)} />
                        {trans('Spin up cloud servers automatically when copies run out of memory')}
                    </label>
                </SettingsRow>

                {form.on ? (
                    <>
                        <SettingsRow
                            label={trans('Account')}
                            hint={elastic.accounts.length ? trans('New servers are created in this account.') : trans('Connect a Hetzner, DigitalOcean, Vultr or AWS account first.')}
                            labelFor="app-elastic-account"
                            error={errors.integration_id}
                            stack={narrow}
                        >
                            <SelectMenu<number>
                                id="app-elastic-account"
                                value={form.integrationId}
                                options={accountOptions}
                                placeholder={trans('Pick an account')}
                                disabled={locked || !elastic.accounts.length}
                                className={select}
                                onValueChange={pickAccount}
                            />
                        </SettingsRow>

                        {account ? (
                            <>
                                {optionsLoading ? (
                                    <p className="border-b-[0.5px] border-edge-tabs py-2.5 text-[12.5px]/[18px] text-fg-muted">{trans('Loading :provider’s regions and sizes…', { provider: account.providerName })}</p>
                                ) : optionsError ? (
                                    <p className="border-b-[0.5px] border-edge-tabs py-2.5 text-[12.5px]/[18px] text-fg-secondary">
                                        {optionsError} {trans('Type the provider’s codes instead.')}
                                    </p>
                                ) : null}

                                <SettingsRow label={trans('Region')} hint={trans('Pick the region closest to the app’s machine.')} labelFor="app-elastic-location" error={errors.location} stack={narrow}>
                                    {listed && locationOptions.length ? (
                                        <SelectMenu<string>
                                            id="app-elastic-location"
                                            value={form.location}
                                            options={locationOptions}
                                            placeholder={trans('Pick a region')}
                                            disabled={locked}
                                            className={select}
                                            onValueChange={pickLocation}
                                        />
                                    ) : (
                                        <div className="dash-field w-[220px]">
                                            <input
                                                id="app-elastic-location"
                                                value={form.location}
                                                onChange={(event) =>
                                                    patch({
                                                        location: event.target.value,
                                                    })
                                                }
                                                type="text"
                                                maxLength={80}
                                                className="font-ui-mono text-[12.5px]"
                                                spellCheck={false}
                                                autoComplete="off"
                                                disabled={locked || optionsLoading}
                                            />
                                        </div>
                                    )}
                                </SettingsRow>

                                <SettingsRow
                                    label={trans('Server size')}
                                    hint={
                                        chosenHourly !== null
                                            ? trans('About :price per worker.', {
                                                  price: perHour(chosenHourly, currency),
                                              })
                                            : trans('Each worker runs on one server this size.')
                                    }
                                    labelFor="app-elastic-type"
                                    error={errors.server_type}
                                    stack={narrow}
                                >
                                    {listed && typeOptions.length ? (
                                        <SelectMenu<string>
                                            id="app-elastic-type"
                                            value={form.serverType}
                                            options={typeOptions}
                                            placeholder={trans('Pick a size')}
                                            disabled={locked}
                                            className={select}
                                            onValueChange={pickType}
                                        />
                                    ) : (
                                        <div className="dash-field w-[220px]">
                                            <input
                                                id="app-elastic-type"
                                                value={form.serverType}
                                                onChange={(event) =>
                                                    patch({
                                                        serverType: event.target.value,
                                                    })
                                                }
                                                type="text"
                                                maxLength={80}
                                                className="font-ui-mono text-[12.5px]"
                                                spellCheck={false}
                                                autoComplete="off"
                                                disabled={locked || optionsLoading}
                                            />
                                        </div>
                                    )}
                                </SettingsRow>

                                <SettingsRow label={trans('Image')} hint={trans('Optional. Ubuntu is picked when blank.')} labelFor="app-elastic-image" error={errors.image} stack={narrow}>
                                    {listed ? (
                                        <SelectMenu<string>
                                            id="app-elastic-image"
                                            value={form.image}
                                            options={imageOptions}
                                            placeholder={trans('Automatic (Ubuntu)')}
                                            disabled={locked}
                                            className={select}
                                            onValueChange={pickImage}
                                        />
                                    ) : (
                                        <div className="dash-field w-[220px]">
                                            <input
                                                id="app-elastic-image"
                                                value={form.image}
                                                onChange={(event) =>
                                                    patch({
                                                        image: event.target.value,
                                                    })
                                                }
                                                type="text"
                                                maxLength={120}
                                                placeholder={trans('Automatic (Ubuntu)')}
                                                className="font-ui-mono text-[12.5px]"
                                                spellCheck={false}
                                                autoComplete="off"
                                                disabled={locked || optionsLoading}
                                            />
                                        </div>
                                    )}
                                </SettingsRow>
                            </>
                        ) : null}

                        <SettingsRow
                            label={trans('Fewest and most workers')}
                            hint={trans('The fewest stay running as warm standby. Up to :max.', { max: String(MAX_NODES) })}
                            error={errors.min_nodes ?? errors.max_nodes}
                            stack={narrow}
                        >
                            <div className="flex items-center gap-2">
                                <div className="dash-field w-[72px]">
                                    <input
                                        value={form.minNodes}
                                        onChange={(event) =>
                                            patch({
                                                minNodes: numberField(event.target.value),
                                            })
                                        }
                                        type="number"
                                        min="0"
                                        max={MAX_NODES}
                                        aria-label={trans('Fewest workers')}
                                        className="font-ui-mono text-[12.5px]"
                                        disabled={locked}
                                    />
                                </div>
                                <span className="text-[12.5px] text-fg-muted">{trans('to')}</span>
                                <div className="dash-field w-[72px]">
                                    <input
                                        value={form.maxNodes}
                                        onChange={(event) =>
                                            patch({
                                                maxNodes: numberField(event.target.value),
                                            })
                                        }
                                        type="number"
                                        min="1"
                                        max={MAX_NODES}
                                        aria-label={trans('Most workers')}
                                        className="font-ui-mono text-[12.5px]"
                                        disabled={locked}
                                    />
                                </div>
                            </div>
                        </SettingsRow>

                        <SettingsRow
                            label={trans('Delete when idle for')}
                            hint={trans(':min to :max minutes without copies.', {
                                min: String(MIN_IDLE),
                                max: String(MAX_IDLE),
                            })}
                            labelFor="app-elastic-idle"
                            error={errors.idle_minutes}
                            stack={narrow}
                        >
                            <div className="flex items-center gap-2">
                                <div className="dash-field w-[96px]">
                                    <input
                                        id="app-elastic-idle"
                                        value={form.idleMinutes}
                                        onChange={(event) =>
                                            patch({
                                                idleMinutes: numberField(event.target.value),
                                            })
                                        }
                                        type="number"
                                        min={MIN_IDLE}
                                        max={MAX_IDLE}
                                        className="font-ui-mono text-[12.5px]"
                                        disabled={locked}
                                    />
                                </div>
                                <span className="text-[12.5px] text-fg-muted">{trans('minutes')}</span>
                            </div>
                        </SettingsRow>

                        <SettingsRow label={trans('Spend cap')} hint={trans('No new worker starts past this hourly total. Blank is no cap.')} labelFor="app-elastic-cap" error={errors.hourly_cap} stack={narrow}>
                            <div className="flex items-center gap-2">
                                <div className="dash-field w-[96px]">
                                    <input
                                        id="app-elastic-cap"
                                        value={form.hourlyCap}
                                        onChange={(event) =>
                                            patch({
                                                hourlyCap: numberField(event.target.value),
                                            })
                                        }
                                        type="number"
                                        min="0.001"
                                        max="10000"
                                        step="0.01"
                                        placeholder={trans('No cap')}
                                        className="font-ui-mono text-[12.5px]"
                                        disabled={locked}
                                    />
                                </div>
                                <span className="text-[12.5px] text-fg-muted">
                                    {currency
                                        ? trans(':currency an hour', {
                                              currency,
                                          })
                                        : trans('an hour')}
                                </span>
                            </div>
                        </SettingsRow>
                    </>
                ) : null}

                {canManage ? (
                    <div className="flex items-center justify-end gap-2 py-2.5">
                        {canAdd ? <DashButton size="sm" icon="plus" label={trans('Add worker')} loading={provisioning} disabled={saving || dirty || !online} onClick={() => void provision()} /> : null}
                        <DashButton size="sm" variant="primary" label={trans('Save cloud workers')} loading={saving} disabled={!dirty || !online || provisioning || !elastic.enabled} onClick={() => void save()} />
                    </div>
                ) : null}
            </div>

            {elastic.nodes.length ? (
                <DashTable
                    className="border-t-[0.5px] border-edge-row"
                    head={
                        <>
                            <DashTh icon="machines-fill" width={180} first>
                                {trans('Machine')}
                            </DashTh>
                            <DashTh icon="globe-fill" width={200}>
                                {trans('Region and size')}
                            </DashTh>
                            <DashTh icon="layers-fill" width={100}>
                                {trans('Copies')}
                            </DashTh>
                            <DashTh icon="activity-fill" width={160}>
                                {trans('Status')}
                            </DashTh>
                            <DashTh fill className="border-r-0!" />
                        </>
                    }
                >
                    {elastic.nodes.map((node) => (
                        <DashTr key={node.id}>
                            <DashTd first height={52}>
                                <span className="flex min-w-0 flex-col">
                                    <span className="truncate text-[12.5px]/[18px] text-fg-primary">{node.name}</span>
                                    <span className="truncate text-[12px]/4 text-fg-muted">{node.address ? `${node.provider} · ${node.address}` : node.provider}</span>
                                </span>
                            </DashTd>
                            <DashTd height={52}>
                                <span className="flex min-w-0 flex-col">
                                    <span className="truncate font-ui-mono text-[12px]/4 text-fg-primary">
                                        {node.location} · {node.serverType}
                                    </span>
                                    {node.hourlyCost !== null ? <span className="truncate text-[12px]/4 text-fg-muted">{perHour(Number(node.hourlyCost), node.currency ?? elastic.currency)}</span> : null}
                                </span>
                            </DashTd>
                            <DashTd height={52}>
                                <span className="text-[12.5px]/[18px] text-fg-secondary">{copies(node.copies)}</span>
                            </DashTd>
                            <DashTd height={52}>
                                <span className="flex min-w-0 flex-col items-start gap-0.5" title={node.error ?? undefined}>
                                    <StatusBadge {...nodeStatus(node)} />
                                    {node.error ? (
                                        <span className="max-w-full truncate text-[12px]/4 text-status-down">{node.error}</span>
                                    ) : node.state === 'ready' && node.idleSince ? (
                                        <span className="truncate text-[12px]/4 text-fg-muted">
                                            {trans('Went idle :when', {
                                                when: timeAgo(node.idleSince),
                                            })}
                                        </span>
                                    ) : null}
                                </span>
                            </DashTd>
                            <DashTd height={52} className="border-r-0! [&>div]:justify-end">
                                {canManage && REMOVABLE.includes(node.state) ? (
                                    <span className="flex w-full items-center justify-end gap-1.5">
                                        {confirming === node.id && removing === null ? <DashButton size="sm" label={trans('Cancel')} onClick={() => setConfirming(null)} /> : null}
                                        <DashButton
                                            size="sm"
                                            variant={confirming === node.id ? 'danger' : 'secondary'}
                                            label={confirming === node.id ? trans('Delete server') : trans('Remove')}
                                            loading={removing === node.id}
                                            disabled={removing !== null && removing !== node.id}
                                            onClick={() => void remove(node)}
                                        />
                                    </span>
                                ) : null}
                            </DashTd>
                        </DashTr>
                    ))}
                </DashTable>
            ) : null}
        </DashTray>
    );
}
