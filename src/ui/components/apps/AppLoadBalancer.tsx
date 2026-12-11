/** resources/js/components/apps/AppLoadBalancer.vue */
import { useRef, useState } from 'react';
import { fieldErrors, sendJson } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import DashTray from '@/ui/components/dash/DashTray';
import FilterPills from '@/ui/components/dash/FilterPills';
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
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import lbRoutes from '@/ui/routes/workspace/apps/scaling/lb';

export type Steering = 'off' | 'dynamic_latency' | 'geo';
export type SessionAffinity = 'none' | 'cookie' | 'ip_cookie';
export type TlsMode = 'dns01' | 'origin_ca' | 'tunnel';
export type Protocol = 'http' | 'tcp';

/** LoadBalancerOrigin::toArray() */
export type LoadBalancerOrigin = {
    machineId: number;
    machineName: string;
    address: string | null;
    port: number;
    replicas: number;
    weight: number;
    tunnelTarget: string | null;
    wireguardIp: string | null;
    ports: number[];
    isEntry: boolean;
    healthy: boolean;
};

export type EdgeCandidate = {
    id: number;
    name: string;
    address: string | null;
    proxy: string | null;
    usable: boolean;
    reason: string | null;
};

export type CloudAccount = {
    id: number;
    provider: string;
    providerName: string;
    label: string;
    regions: { id: string; name: string }[];
};

export type LoadBalancerDriver = {
    key: string;
    name: string;
    description: string;
    needsMultiEntry: boolean;
    usable: boolean;
    reason: string | null;
    // What the driver found: Cloudflare's zone, edge candidates, cloud
    // accounts. Extension drivers send their own.
    details: {
        integrationId?: number;
        account?: string;
        zone?: string;
        mode?: string;
        hasLoadBalancing?: boolean;
        fallbackReason?: string | null;
        candidates?: EdgeCandidate[];
        accounts?: CloudAccount[];
        [key: string]: unknown;
    };
};

export type DnsRecord = {
    type: string;
    name: string;
    value: string;
    machine: string;
    weight: number;
};

/** AppLoadBalancing::props() */
export type LoadBalancerProps = {
    enabled: boolean;
    recommended: string;
    setting: {
        driver: string;
        steering: Steering;
        sessionAffinity: SessionAffinity;
        tlsMode: TlsMode;
        edgeNodes: number[];
        integrationId: number | null;
        region: string | null;
        protocol: Protocol;
        forceDnsFallback: boolean;
    };
    state: 'idle' | 'syncing' | 'active' | 'degraded' | 'failed' | 'removing';
    mode: string | null;
    address: string | null;
    hostname: string | null;
    error: string | null;
    syncedAt: string | null;
    hasOriginCa: boolean;
    origins: LoadBalancerOrigin[];
    drivers: LoadBalancerDriver[];
    // The saved driver's own props: Cloudflare's notice, the external
    // driver's records and configs.
    details: {
        mode?: string;
        zone?: string | null;
        fallbackNotice?: string | null;
        healthPath?: string;
        expectedStatus?: number;
        dnsRecords?: DnsRecord[];
        haproxy?: string;
        nginx?: string;
        [key: string]: unknown;
    };
};

type Setting = LoadBalancerProps['setting'];

type Form = {
    driver: string;
    steering: Steering;
    sessionAffinity: SessionAffinity;
    tlsMode: TlsMode;
    edgeNodes: number[];
    integrationId: number | null;
    region: string;
    protocol: Protocol;
    originCert: string;
    originKey: string;
    clearOriginCa: boolean;
};

type Props = {
    service: string;
    /** The workspace the routes are on (the Vue component built its URLs from the page's path). */
    workspaceSlug: string;
    machineId: number;
    canManage: boolean;
    online: boolean;
    loadBalancer: LoadBalancerProps;
    onUpdated?: (scaling: Record<string, unknown>) => void;
};

function formOf(s: Setting): Form {
    return {
        driver: s.driver,
        steering: s.steering,
        sessionAffinity: s.sessionAffinity,
        tlsMode: s.tlsMode,
        edgeNodes: [...s.edgeNodes],
        integrationId: s.integrationId,
        region: s.region ?? '',
        protocol: s.protocol,
        originCert: '',
        originKey: '',
        clearOriginCa: false,
    };
}

const sameIds = (a: number[], b: number[]) => a.length === b.length && [...a].sort().every((id, i) => id === [...b].sort()[i]);

function isDirtyAgainst(form: Form, s: Setting): boolean {
    return (
        form.driver !== s.driver ||
        form.steering !== s.steering ||
        form.sessionAffinity !== s.sessionAffinity ||
        form.tlsMode !== s.tlsMode ||
        !sameIds(form.edgeNodes, s.edgeNodes) ||
        form.integrationId !== s.integrationId ||
        form.region.trim() !== (s.region ?? '') ||
        form.protocol !== s.protocol ||
        form.originCert.trim() !== '' ||
        form.originKey.trim() !== '' ||
        form.clearOriginCa
    );
}

function modeLabel(mode: string | null | undefined): string | null {
    if (mode === 'cloudflare_lb') return trans('It runs as a Cloudflare Load Balancer.');
    if (mode === 'cloudflare_dns') return trans('It runs as free proxied multi-origin DNS.');

    return null;
}

function weight(value: number): string {
    return `${Math.round(value * 1000) / 10}%`;
}

function copies(n: number): string {
    return n === 1 ? trans('1 copy') : trans(':count copies', { count: String(n) });
}

function copy(value: string): void {
    void navigator.clipboard.writeText(value).then(
        () => toast.success(trans('Copied.')),
        () => toast.error(trans('Couldn’t copy. Select the text instead.')),
    );
}

const select = 'h-[30px] w-[220px] rounded-[7px] border-[0.5px] border-edge-card bg-surface-field pr-[9px] pl-2.5 text-[13px]/5 text-fg-primary shadow-field';

export default function AppLoadBalancer({ service, workspaceSlug, machineId, canManage, online, loadBalancer, onUpdated }: Props) {
    const narrow = useMediaQuery('(max-width: 639px)');

    const [form, setForm] = useState<Form>(() => formOf(loadBalancer.setting));
    const [configTab, setConfigTab] = useState<'dns' | 'haproxy' | 'nginx'>('dns');
    const [saving, setSaving] = useState(false);
    const [syncing, setSyncing] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    // What the form was last filled from.
    const baseline = useRef<Setting>({
        ...loadBalancer.setting,
        edgeNodes: [...loadBalancer.setting.edgeNodes],
    });

    function patch(change: Partial<Form>): void {
        setForm((was) => ({ ...was, ...change }));
    }

    function fill(lb: LoadBalancerProps): void {
        baseline.current = {
            ...lb.setting,
            edgeNodes: [...lb.setting.edgeNodes],
        };
        setForm(formOf(lb.setting));
    }

    // A form nobody has touched follows what's saved (comparing against prior baseline, not incoming props).
    useWatch(loadBalancer, (next) => {
        if (!isDirtyAgainst(form, baseline.current)) fill(next);
        else
            baseline.current = {
                ...next.setting,
                edgeNodes: [...next.setting.edgeNodes],
            };
    });

    const dirty = isDirtyAgainst(form, loadBalancer.setting);

    const chosen = loadBalancer.drivers.find((d) => d.key === form.driver) ?? null;
    // The saved driver's props only describe the driver that was saved.
    const savedDetails: LoadBalancerProps['details'] = loadBalancer.setting.driver === form.driver ? loadBalancer.details : {};
    const locked = !canManage || saving || !loadBalancer.enabled;

    const steeringOptions = [
        { value: 'off' as Steering, label: trans('Weighted') },
        {
            value: 'dynamic_latency' as Steering,
            label: trans('Dynamic latency'),
        },
        { value: 'geo' as Steering, label: trans('Geo') },
    ];
    const affinityOptions = [
        { value: 'none' as SessionAffinity, label: trans('None') },
        { value: 'cookie' as SessionAffinity, label: trans('Cookie') },
        { value: 'ip_cookie' as SessionAffinity, label: trans('IP cookie') },
    ];
    const tlsOptions = [
        { value: 'dns01' as TlsMode, label: trans('ACME DNS-01') },
        { value: 'origin_ca' as TlsMode, label: trans('Origin CA cert') },
        { value: 'tunnel' as TlsMode, label: trans('Cloudflare Tunnel') },
    ];
    const protocolOptions = [
        { value: 'http' as Protocol, label: trans('HTTP') },
        { value: 'tcp' as Protocol, label: trans('TCP') },
    ];
    const configTabs = [
        { value: 'dns' as const, label: trans('DNS records') },
        { value: 'haproxy' as const, label: trans('HAProxy') },
        { value: 'nginx' as const, label: trans('nginx') },
    ];

    const cloudflare = (() => {
        if (form.driver !== 'cloudflare') return undefined;
        const d = chosen?.details;

        return d && !Array.isArray(d) && Object.keys(d).length > 0 ? d : undefined;
    })();
    const fullCloudflare = !!cloudflare?.hasLoadBalancing;

    const candidates: EdgeCandidate[] = form.driver === 'edge_proxy' ? (chosen?.details.candidates ?? []) : [];

    const accounts: CloudAccount[] = form.driver === 'cloud_lb' ? (chosen?.details.accounts ?? []) : [];
    const account = accounts.find((a) => a.id === form.integrationId) ?? null;
    const accountOptions: SelectMenuOption<number>[] = accounts.map((a) => ({
        value: a.id,
        label: a.label,
        hint: a.providerName,
    }));
    const regionOptions: SelectMenuOption<string>[] = (account?.regions ?? []).map((r) => ({
        value: r.id,
        label: r.name,
        hint: r.id,
    }));

    function pickAccount(value: number | string | null): void {
        const next = value === null || value === '' ? null : Number(value);
        if (next === form.integrationId) return;
        // A region from another account doesn't carry over.
        const regions = accounts.find((a) => a.id === next)?.regions ?? [];
        const keep = regions.length > 0 && regions.some((r) => r.id === form.region);
        patch({ integrationId: next, ...(keep ? {} : { region: '' }) });
    }

    const status: { status: DashStatus; label: string } = (() => {
        switch (loadBalancer.state) {
            case 'active':
                return { status: 'live', label: trans('Active') };
            case 'syncing':
                return { status: 'deploying', label: trans('Syncing') };
            case 'degraded':
                return { status: 'pending', label: trans('Degraded') };
            case 'failed':
                return { status: 'down', label: trans('Failed') };
            case 'removing':
                return { status: 'deploying', label: trans('Removing') };
            default:
                return { status: 'pending', label: trans('Not set up') };
        }
    })();

    const configured = loadBalancer.state !== 'idle';
    const targetAddress = loadBalancer.address ?? loadBalancer.hostname ?? '';

    const dnsText = (savedDetails.dnsRecords ?? []).map((r) => `${r.name} ${r.type} ${r.value}`).join('\n');
    // What the Copy button copies: the records, or the config shown.
    const configText: string = (() => {
        if (configTab === 'dns') return dnsText;
        const snippet = savedDetails[configTab];

        return typeof snippet === 'string' ? snippet : '';
    })();

    const args = { workspace: workspaceSlug, machine: machineId, service };

    async function save(): Promise<void> {
        if (saving) return;
        setSaving(true);
        setErrors({});
        try {
            // Every driver's fields go each time, so switching back keeps them.
            const body: Record<string, unknown> = {
                driver: form.driver,
                steering: form.steering,
                session_affinity: form.sessionAffinity,
                tls_mode: form.tlsMode,
                edge_nodes: form.edgeNodes,
                integration_id: form.integrationId,
                region: form.region.trim() || null,
                protocol: form.protocol,
                force_dns_fallback: loadBalancer.setting.forceDnsFallback,
            };
            if (form.driver === 'cloudflare' && form.tlsMode === 'origin_ca') {
                if (form.clearOriginCa) body.clear_origin_ca = true;
                else if (form.originCert.trim() || form.originKey.trim()) {
                    body.origin_ca_cert = form.originCert;
                    body.origin_ca_key = form.originKey;
                }
            }
            const answer = await sendJson(onWorkspace(lbRoutes.update(args)).url, 'PUT', body);
            if (answer.ok) {
                // Never kept on the page once sent.
                patch({ originCert: '', originKey: '', clearOriginCa: false });
                onUpdated?.(answer.body);
                const lb = answer.body.loadBalancer as LoadBalancerProps | undefined;
                if (lb?.state === 'failed') toast.error(lb.error ?? trans('Saved, but the load balancer didn’t sync.'));
                else toast.success(trans('Load balancer saved.'));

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

    async function sync(): Promise<void> {
        if (syncing) return;
        setSyncing(true);
        try {
            const answer = await sendJson(onWorkspace(lbRoutes.sync(args)).url, 'POST');
            if (!answer.ok) {
                toast.error(describe(answer.status, answer.body));

                return;
            }
            onUpdated?.(answer.body);
            const lb = answer.body.loadBalancer as LoadBalancerProps | undefined;
            if (lb?.state === 'failed') toast.error(lb.error ?? trans('The load balancer didn’t sync.'));
            else toast.success(trans('Load balancer synced.'));
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setSyncing(false);
        }
    }

    const edgeError = errors.edge_nodes ?? Object.entries(errors).find(([k]) => k.startsWith('edge_nodes.'))?.[1] ?? null;

    function toggleEdge(id: number, on: boolean): void {
        patch({
            edgeNodes: on ? [...form.edgeNodes, id] : form.edgeNodes.filter((n) => n !== id),
        });
    }

    const modeText = modeLabel(loadBalancer.mode);

    return (
        <DashTray icon="globe-fill" title={trans('Load balancer')} actions={<StatusBadge {...status} />}>
            <div className="flex flex-col px-[18px] pt-1 pb-1">
                {!loadBalancer.enabled ? <p className="border-b-[0.5px] border-edge-tabs pt-1 pb-2.5 text-[12.5px]/[18px] text-fg-secondary">{trans('Load balancing isn’t enabled on this workspace.')}</p> : null}

                {/* What runs now */}
                {configured ? (
                    <div className="flex flex-col gap-1 border-b-[0.5px] border-edge-tabs pt-1 pb-2.5 text-[12.5px]/[18px]">
                        <p className="text-fg-secondary">
                            {targetAddress ? (
                                <span>
                                    {trans('Traffic reaches :address.', {
                                        address: targetAddress,
                                    })}{' '}
                                </span>
                            ) : null}
                            {modeText ? <span>{modeText} </span> : null}
                            {loadBalancer.syncedAt ? (
                                <span className="text-fg-muted">
                                    {trans('Synced :when.', {
                                        when: timeAgo(loadBalancer.syncedAt),
                                    })}
                                </span>
                            ) : null}
                        </p>
                        {loadBalancer.error ? <p className="text-status-down">{loadBalancer.error}</p> : null}
                    </div>
                ) : null}

                {/* Driver */}
                <SettingsRow label={trans('How traffic is shared')} hint={trans('Where requests enter before they reach the app’s copies.')} error={errors.driver ?? errors.lb} stack={true}>
                    <div role="radiogroup" aria-label={trans('How traffic is shared')} className="flex flex-col gap-2">
                        {loadBalancer.drivers.map((option) => (
                            <label key={option.key} className={cn('flex items-start gap-2 text-[12.5px]/[18px]', option.usable || option.key === form.driver ? 'cursor-pointer' : 'cursor-not-allowed opacity-60')}>
                                <input
                                    type="radio"
                                    name="app-lb-driver"
                                    className="mt-[3px]"
                                    value={option.key}
                                    checked={form.driver === option.key}
                                    onChange={() => patch({ driver: option.key })}
                                    disabled={locked || (!option.usable && option.key !== form.driver)}
                                />
                                <span className="flex min-w-0 flex-col">
                                    <span className="flex items-center gap-1.5">
                                        <span className="text-fg-primary">{option.name}</span>
                                        {option.key === loadBalancer.recommended ? (
                                            <span className="rounded-[5px] border-[0.5px] border-edge-row bg-surface-well px-1.5 text-[11px]/4 text-fg-secondary">{trans('Recommended')}</span>
                                        ) : null}
                                    </span>
                                    <span className="text-[12px]/[17px] text-fg-muted">{option.description}</span>
                                    {!option.usable && option.reason ? <span className="text-[12px]/[17px] text-fg-secondary">{option.reason}</span> : null}
                                </span>
                            </label>
                        ))}
                    </div>
                </SettingsRow>

                {/* Cloudflare */}
                {form.driver === 'cloudflare' && cloudflare ? (
                    <>
                        <SettingsRow
                            label={trans('Cloudflare zone')}
                            hint={fullCloudflare ? trans('Health checks and weighted origins through Cloudflare Load Balancing.') : (cloudflare.fallbackReason ?? null)}
                            stack={narrow}
                        >
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="font-ui-mono text-[12.5px] text-fg-primary">{cloudflare.zone}</span>
                                <span className="rounded-[5px] border-[0.5px] border-edge-row bg-surface-well px-1.5 text-[11px]/4 text-fg-secondary">
                                    {fullCloudflare ? trans('Cloudflare Load Balancer') : trans('Free proxied multi-origin DNS')}
                                </span>
                            </div>
                        </SettingsRow>
                        {savedDetails.fallbackNotice ? <p className="border-b-[0.5px] border-edge-tabs py-2.5 text-[12.5px]/[18px] text-fg-secondary">{savedDetails.fallbackNotice}</p> : null}
                        {fullCloudflare ? (
                            <>
                                <SettingsRow label={trans('Steering')} hint={trans('How Cloudflare picks a machine for each visitor.')} error={errors.steering} stack={narrow}>
                                    <FilterPills
                                        value={form.steering}
                                        onValueChange={(steering) => patch({ steering })}
                                        options={steeringOptions}
                                        label={trans('Steering')}
                                        inert={locked || undefined}
                                        className={cn(locked && 'opacity-60')}
                                    />
                                </SettingsRow>
                                <SettingsRow label={trans('Session affinity')} hint={trans('Keeps a visitor on the same machine between requests.')} error={errors.session_affinity} stack={narrow}>
                                    <FilterPills
                                        value={form.sessionAffinity}
                                        onValueChange={(sessionAffinity) => patch({ sessionAffinity })}
                                        options={affinityOptions}
                                        label={trans('Session affinity')}
                                        inert={locked || undefined}
                                        className={cn(locked && 'opacity-60')}
                                    />
                                </SettingsRow>
                            </>
                        ) : null}
                        <SettingsRow
                            label={trans('Origin TLS')}
                            hint={
                                form.tlsMode === 'dns01'
                                    ? trans('Each machine gets its own certificate through a Cloudflare DNS check.')
                                    : form.tlsMode === 'origin_ca'
                                      ? trans('Every machine serves one Cloudflare Origin CA certificate.')
                                      : trans('Machines are reached through their Cloudflare Tunnel, with no open ports.')
                            }
                            error={errors.tls_mode}
                            stack={narrow}
                        >
                            <FilterPills
                                value={form.tlsMode}
                                onValueChange={(tlsMode) => patch({ tlsMode })}
                                options={tlsOptions}
                                label={trans('Origin TLS')}
                                inert={locked || undefined}
                                className={cn(locked && 'opacity-60')}
                            />
                        </SettingsRow>
                        {form.tlsMode === 'origin_ca' ? (
                            <SettingsRow
                                label={trans('Origin CA certificate')}
                                hint={loadBalancer.hasOriginCa ? trans('A certificate is saved. Paste a new one to replace it.') : trans('Paste the certificate and private key from Cloudflare, as PEM blocks.')}
                                error={errors.origin_ca_cert ?? errors.origin_ca_key}
                                stack={true}
                            >
                                <div className="flex flex-col gap-2">
                                    {loadBalancer.hasOriginCa ? (
                                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]/[18px]">
                                            <span className="text-fg-primary">{trans('Origin CA certificate saved')}</span>
                                            <label className="flex items-center gap-2 text-fg-secondary">
                                                <input
                                                    type="checkbox"
                                                    checked={form.clearOriginCa}
                                                    onChange={(event) =>
                                                        patch({
                                                            clearOriginCa: event.target.checked,
                                                        })
                                                    }
                                                    disabled={locked}
                                                />
                                                {trans('Remove certificate')}
                                            </label>
                                        </div>
                                    ) : null}
                                    {!form.clearOriginCa ? (
                                        <>
                                            <div className="dash-field h-auto! items-start py-2">
                                                <textarea
                                                    value={form.originCert}
                                                    onChange={(event) =>
                                                        patch({
                                                            originCert: event.target.value,
                                                        })
                                                    }
                                                    rows={3}
                                                    className="resize-y font-ui-mono text-[12px]/[17px]"
                                                    placeholder="-----BEGIN CERTIFICATE-----"
                                                    spellCheck={false}
                                                    autoComplete="off"
                                                    aria-label={trans('Certificate')}
                                                    disabled={locked}
                                                />
                                            </div>
                                            <div className="dash-field h-auto! items-start py-2">
                                                <textarea
                                                    value={form.originKey}
                                                    onChange={(event) =>
                                                        patch({
                                                            originKey: event.target.value,
                                                        })
                                                    }
                                                    rows={3}
                                                    className="resize-y font-ui-mono text-[12px]/[17px]"
                                                    placeholder="-----BEGIN PRIVATE KEY-----"
                                                    spellCheck={false}
                                                    autoComplete="off"
                                                    aria-label={trans('Private key')}
                                                    disabled={locked}
                                                />
                                            </div>
                                        </>
                                    ) : null}
                                </div>
                            </SettingsRow>
                        ) : null}
                    </>
                ) : null}

                {/* Dedicated edge proxies */}
                {form.driver === 'edge_proxy' ? (
                    <SettingsRow label={trans('Edge machines')} hint={trans('Their proxies serve the app’s domains and send requests to every copy over the private network.')} error={edgeError} stack={true}>
                        {candidates.length ? (
                            <div className="flex flex-col gap-1.5">
                                {candidates.map((node) => (
                                    <label key={node.id} className="flex flex-wrap items-center gap-x-2 text-[12.5px]/[18px] text-fg-primary">
                                        <input
                                            type="checkbox"
                                            value={node.id}
                                            checked={form.edgeNodes.includes(node.id)}
                                            onChange={(event) => toggleEdge(node.id, event.target.checked)}
                                            disabled={locked || (!node.usable && !form.edgeNodes.includes(node.id))}
                                        />
                                        <span>{node.name}</span>
                                        {node.proxy ? <span className="text-fg-muted">{node.proxy}</span> : null}
                                        {node.address ? <span className="font-ui-mono text-[12px] text-fg-muted">{node.address}</span> : null}
                                        {!node.usable && node.reason ? <span className="text-fg-secondary">{node.reason}</span> : null}
                                    </label>
                                ))}
                            </div>
                        ) : (
                            <p className="text-[12.5px]/[18px] text-fg-muted">{chosen?.reason ?? trans('No machine can act as an edge yet.')}</p>
                        )}
                    </SettingsRow>
                ) : null}

                {/* Cloud provider load balancer */}
                {form.driver === 'cloud_lb' ? (
                    <>
                        <SettingsRow label={trans('Account')} hint={trans('The load balancer is created in this account.')} labelFor="app-lb-account" error={errors.integration_id} stack={narrow}>
                            <SelectMenu<number>
                                id="app-lb-account"
                                value={form.integrationId}
                                options={accountOptions}
                                placeholder={trans('Pick an account')}
                                disabled={locked || !accounts.length}
                                className={select}
                                onValueChange={pickAccount}
                            />
                        </SettingsRow>
                        {account ? (
                            <SettingsRow
                                label={trans('Region')}
                                hint={regionOptions.length ? trans('Pick the region closest to the machines.') : trans('Regions couldn’t be listed. Type the provider’s region code.')}
                                labelFor="app-lb-region"
                                error={errors.region}
                                stack={narrow}
                            >
                                {regionOptions.length ? (
                                    <SelectMenu<string>
                                        id="app-lb-region"
                                        value={form.region}
                                        options={regionOptions}
                                        placeholder={trans('Pick a region')}
                                        disabled={locked}
                                        className={select}
                                        onValueChange={(region) => patch({ region })}
                                    />
                                ) : (
                                    <div className="dash-field w-[220px]">
                                        <input
                                            id="app-lb-region"
                                            value={form.region}
                                            onChange={(event) =>
                                                patch({
                                                    region: event.target.value,
                                                })
                                            }
                                            type="text"
                                            maxLength={80}
                                            className="font-ui-mono text-[12.5px]"
                                            spellCheck={false}
                                            autoComplete="off"
                                            disabled={locked}
                                        />
                                    </div>
                                )}
                            </SettingsRow>
                        ) : null}
                        <SettingsRow
                            label={trans('Protocol')}
                            hint={form.protocol === 'http' ? trans('The load balancer reads each request.') : trans('The load balancer passes connections through as they are.')}
                            error={errors.protocol}
                            stack={narrow}
                        >
                            <FilterPills
                                value={form.protocol}
                                onValueChange={(protocol) => patch({ protocol })}
                                options={protocolOptions}
                                label={trans('Protocol')}
                                inert={locked || undefined}
                                className={cn(locked && 'opacity-60')}
                            />
                        </SettingsRow>
                    </>
                ) : null}

                {/* External or your own */}
                {form.driver === 'external' ? (
                    loadBalancer.setting.driver !== 'external' ? (
                        <p className="border-b-[0.5px] border-edge-tabs py-2.5 text-[12.5px]/[18px] text-fg-muted">{trans('Save to see each machine’s address and configs to copy.')}</p>
                    ) : (
                        <>
                            <SettingsRow
                                label={trans('Health check')}
                                hint={trans('Your load balancer should expect :status from it.', {
                                    status: String(savedDetails.expectedStatus ?? 200),
                                })}
                                stack={narrow}
                            >
                                <span className="font-ui-mono text-[12.5px] text-fg-primary">{savedDetails.healthPath ?? '/'}</span>
                            </SettingsRow>
                            <div className="flex flex-col gap-2 border-b-[0.5px] border-edge-tabs py-2.5">
                                <div className="flex items-center gap-2">
                                    <FilterPills value={configTab} onValueChange={setConfigTab} options={configTabs} label={trans('Config')} />
                                    <span className="grow" />
                                    <DashButton size="sm" icon="copy" label={trans('Copy')} disabled={!configText} onClick={() => copy(configText)} />
                                </div>
                                {configTab === 'dns' ? (
                                    !savedDetails.dnsRecords?.length ? (
                                        <p className="text-[12.5px]/[18px] text-fg-muted">{trans('No machine has a public address to point a record at yet.')}</p>
                                    ) : (
                                        <DashTable
                                            className="rounded-[8px] border-[0.5px] border-edge-row"
                                            head={
                                                <>
                                                    <DashTh width={70} first>
                                                        {trans('Type')}
                                                    </DashTh>
                                                    <DashTh fill>{trans('Name')}</DashTh>
                                                    <DashTh width={150}>{trans('Value')}</DashTh>
                                                    <DashTh width={80} className="border-r-0!">
                                                        {trans('Weight')}
                                                    </DashTh>
                                                </>
                                            }
                                        >
                                            {savedDetails.dnsRecords.map((record) => (
                                                <DashTr key={`${record.type}-${record.value}`}>
                                                    <DashTd first>
                                                        <span className="font-ui-mono text-[12px]/4 text-fg-primary">{record.type}</span>
                                                    </DashTd>
                                                    <DashTd>
                                                        <span className="flex min-w-0 flex-col">
                                                            <span className="truncate font-ui-mono text-[12px]/4 text-fg-primary">{record.name}</span>
                                                            <span className="text-[12px]/4 text-fg-muted">{record.machine}</span>
                                                        </span>
                                                    </DashTd>
                                                    <DashTd>
                                                        <span className="font-ui-mono text-[12px]/4 text-fg-primary">{record.value}</span>
                                                    </DashTd>
                                                    <DashTd>
                                                        <span className="font-ui-mono text-[12px]/4 text-fg-secondary">{record.weight}</span>
                                                    </DashTd>
                                                </DashTr>
                                            ))}
                                        </DashTable>
                                    )
                                ) : (
                                    <pre className="max-h-[280px] overflow-auto rounded-[8px] border-[0.5px] border-edge-row bg-surface-well px-3 py-2.5 font-ui-mono text-[12px]/[18px] text-fg-primary">{configText}</pre>
                                )}
                            </div>
                        </>
                    )
                ) : null}

                {canManage ? (
                    <div className="flex items-center justify-end gap-2 py-2.5">
                        {configured && loadBalancer.enabled ? <DashButton size="sm" label={trans('Sync now')} loading={syncing} disabled={saving || !online} onClick={() => void sync()} /> : null}
                        <DashButton
                            size="sm"
                            variant="primary"
                            label={trans('Save load balancer')}
                            loading={saving}
                            disabled={!dirty || !online || syncing || !loadBalancer.enabled || !chosen?.usable}
                            onClick={() => void save()}
                        />
                    </div>
                ) : null}
            </div>

            {/* Live origins */}
            {loadBalancer.origins.length ? (
                <DashTable
                    className="border-t-[0.5px] border-edge-row"
                    head={
                        <>
                            <DashTh icon="machines-fill" width={160} first>
                                {trans('Machine')}
                            </DashTh>
                            <DashTh icon="globe-fill" fill>
                                {trans('Address or tunnel')}
                            </DashTh>
                            <DashTh icon="layers-fill" width={100}>
                                {trans('Copies')}
                            </DashTh>
                            <DashTh width={80}>{trans('Weight')}</DashTh>
                            <DashTh icon="activity-fill" width={120} className="border-r-0!">
                                {trans('Status')}
                            </DashTh>
                        </>
                    }
                >
                    {loadBalancer.origins.map((origin) => (
                        <DashTr key={origin.machineId}>
                            <DashTd first>
                                <span className="flex min-w-0 flex-col">
                                    <span className="truncate text-[12.5px]/[18px] text-fg-primary">{origin.machineName}</span>
                                    {origin.isEntry ? <span className="text-[12px]/4 text-fg-muted">{trans('Entry machine')}</span> : null}
                                </span>
                            </DashTd>
                            <DashTd>
                                <span className="truncate font-ui-mono text-[12px]/4 text-fg-secondary">{origin.address ?? origin.tunnelTarget ?? origin.wireguardIp ?? trans('No address')}</span>
                            </DashTd>
                            <DashTd>
                                <span className="text-[12.5px]/[18px] text-fg-secondary">{copies(origin.replicas)}</span>
                            </DashTd>
                            <DashTd>
                                <span className="font-ui-mono text-[12px]/4 text-fg-secondary">{weight(origin.weight)}</span>
                            </DashTd>
                            <DashTd>
                                <StatusBadge status={origin.healthy ? 'live' : 'down'} label={origin.healthy ? trans('Serving') : trans('Not reporting')} />
                            </DashTd>
                        </DashTr>
                    ))}
                </DashTable>
            ) : null}
        </DashTray>
    );
}
