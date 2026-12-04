/** resources/js/components/deploy/AddressField.vue */
import { Check, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import FilterPills from '@/ui/components/dash/FilterPills';
import type { CloudflareCheck } from '@/ui/components/integrations/cloudflare';
import CloudflareDnsNote from '@/ui/components/integrations/CloudflareDnsNote';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuOption } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import {
    SolarCircleAlert as CircleAlert,
    SolarCircleCheck as CircleCheck,
    SolarCopy as Copy,
    SolarLockKeyhole as LockKeyhole,
} from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import { DOMAIN_PATTERN, PROXY_NAMES, bareDomain, isProxy } from './address';
import type { AddressMode, Proxy } from './address';
import { error as errorClass, field, hint, iconButton, label, select } from './styles';
import TrimmedInput from './TrimmedInput';

type DomainCheck = {
    domain: string;
    status: 'ready' | 'missing' | 'elsewhere' | 'proxied';
    expected: string | null;
    found: string[];
    record: { type: string; name: string; value: string } | null;
    /** The domain is in a connected Cloudflare account, which can point it here. */
    cloudflare?: CloudflareCheck | null;
    wildcard?: Omit<DomainCheck, 'wildcard'>;
};

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function AddressField({
    mode,
    onModeChange,
    domain,
    onDomainChange,
    wildcard,
    onWildcardChange,
    proxy,
    onProxyChange,
    https,
    onHttpsChange,
    machineId,
    service,
    freeAddress = null,
    offersFree = false,
    machineProxy = null,
    canChooseProxy = false,
    canChooseHttps = false,
    canUseExternalProxy = false,
    takenDomains = [],
    errors = {},
}: {
    mode: AddressMode;
    onModeChange: (mode: AddressMode) => void;
    domain: string;
    onDomainChange: (domain: string) => void;
    wildcard: boolean;
    onWildcardChange: (wildcard: boolean) => void;
    proxy: string;
    onProxyChange: (proxy: string) => void;
    https: boolean;
    onHttpsChange: (https: boolean) => void;
    machineId: number;
    service: string;
    /** Like 203-0-113-7.sslip.io: names under it point at the machine. */
    freeAddress?: string | null;
    /** The deploy gives the app a free address unless told not to. */
    offersFree?: boolean;
    machineProxy?: string | null;
    canChooseProxy?: boolean;
    canChooseHttps?: boolean;
    /** None: don't install or start a proxy. Needs a new enough daemon. */
    canUseExternalProxy?: boolean;
    /** Domains other apps on the machine serve. */
    takenDomains?: { domain: string; app: string }[];
    errors?: Record<string, string>;
}) {
    const page = usePage<{ workspace: { slug: string } }>();
    const workspaceSlug = page.props.workspace.slug;

    const freeName = freeAddress && service ? `${service}.${freeAddress}` : null;

    const modes = [
        { value: 'free' as AddressMode, label: trans('Free address') },
        { value: 'domain' as AddressMode, label: trans('Your domain') },
        { value: 'none' as AddressMode, label: trans('None') },
    ];

    const currentProxy: Proxy = isProxy(machineProxy) ? machineProxy : 'caddy';
    const chosenProxy: Proxy = isProxy(proxy) ? proxy : currentProxy;
    const proxyOptions: SelectMenuOption<Proxy>[] = [
        {
            value: 'caddy',
            label: 'Caddy',
            hint: trans('HTTPS on its own, wildcard subdomains too'),
        },
        {
            value: 'nginx',
            label: 'nginx',
            hint: trans('HTTPS from Let’s Encrypt, through certbot'),
        },
        {
            value: 'apache',
            label: 'Apache',
            hint: trans('HTTPS from Let’s Encrypt, through certbot'),
        },
        { value: 'traefik', label: 'Traefik', hint: trans('HTTPS on its own') },
        ...(canUseExternalProxy
            ? [
                  {
                      value: 'none' as Proxy,
                      label: trans('None'),
                      hint: trans('A proxy you run yourself, or a Cloudflare Tunnel. ServerOS won’t install or start one.'),
                  },
              ]
            : []),
    ];

    // Only the domain field when the app has no free address to offer.
    const showsDomain = !offersFree || mode === 'domain';

    const owner = (() => {
        const wanted = bareDomain(domain);
        if (!wanted || !showsDomain) return null;

        return takenDomains.find((entry) => entry.domain === wanted && entry.app !== service)?.app ?? null;
    })();

    const [dns, setDns] = useState<DomainCheck | null>(null);
    const [dnsChecking, setDnsChecking] = useState(false);
    const dnsRequest = useRef(0);

    // What a check reads when it runs, which can be after a later render.
    const latest = useRef({ domain, wildcard, showsDomain, machineId, workspaceSlug });
    useEffect(() => {
        latest.current = { domain, wildcard, showsDomain, machineId, workspaceSlug };
    });

    async function checkDomain(): Promise<void> {
        const now = latest.current;
        const wanted = bareDomain(now.domain);
        const requestId = ++dnsRequest.current;

        if (!now.showsDomain || !DOMAIN_PATTERN.test(wanted)) {
            setDns(null);
            setDnsChecking(false);

            return;
        }

        setDnsChecking(true);

        try {
            const response = await fetch(
                onWorkspace(
                    machinesRoutes.domainCheck({
                        workspace: now.workspaceSlug,
                        machine: now.machineId,
                    }),
                ).url,
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        'X-CSRF-TOKEN': csrf(),
                    },
                    body: JSON.stringify({
                        domain: wanted,
                        wildcard: now.wildcard,
                    }),
                },
            );

            if (requestId === dnsRequest.current) {
                const next = response.ok ? ((await response.json()) as DomainCheck) : null;
                if (requestId === dnsRequest.current) setDns(next);
            }
        } catch {
            if (requestId === dnsRequest.current) setDns(null);
        } finally {
            if (requestId === dnsRequest.current) setDnsChecking(false);
        }
    }

    useWatch(`${domain}\u0000${wildcard}\u0000${machineId}\u0000${showsDomain}`, () => {
        setDns(null);
        const timer = setTimeout(() => void checkDomain(), 500);

        return () => clearTimeout(timer);
    });

    const [copied, setCopied] = useState<string | null>(null);

    async function copy(key: string, value: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(key);
            setTimeout(() => {
                setCopied((current) => (current === key ? null : current));
            }, 1600);
        } catch {
            // Nothing to do: the value stays selectable.
        }
    }

    const domainInput = useRef<HTMLInputElement | null>(null);

    function chooseMode(next: AddressMode): void {
        onModeChange(next);
        if (next === 'domain') setTimeout(() => domainInput.current?.focus(), 0);
    }

    return (
        <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={showsDomain ? 'deploy-domain' : undefined} className={label}>
                    {offersFree ? trans('Address') : trans('Domain')}
                    {!offersFree ? <span className="font-normal text-fg-faint">{' ' + trans('(optional)')}</span> : null}
                </label>
                {offersFree ? <FilterPills<AddressMode> value={mode} options={modes} label={trans('Address')} onValueChange={chooseMode} /> : null}
            </div>

            {offersFree && mode === 'free' ? (
                <>
                    <div className="dash-field bg-surface-field-readonly font-ui-mono text-[12.5px] text-fg-secondary">
                        <LockKeyhole className="size-3.5 shrink-0 text-fg-muted" strokeWidth={1.75} aria-hidden="true" />
                        <span className="min-w-0 truncate">https://{freeName ?? `…${freeAddress ?? ''}`}</span>
                    </div>
                    <p className={hint}>
                        {chosenProxy === 'none'
                            ? trans('The name points at this machine. ServerOS won’t serve it. Point your tunnel or proxy at the app’s port.')
                            : trans('Works as soon as it’s deployed, with HTTPS. Swap in your own domain any time.')}
                    </p>
                </>
            ) : offersFree && mode === 'none' ? (
                <p className={hint}>{trans('It only listens on the machine itself. Give it an address any time from its page.')}</p>
            ) : null}

            {showsDomain ? (
                <>
                    <div className={field}>
                        <TrimmedInput
                            id="deploy-domain"
                            ref={domainInput}
                            value={domain}
                            onValueChange={(value) => onDomainChange(value)}
                            placeholder={trans('app.example.com')}
                            autoComplete="off"
                            spellCheck="false"
                        />
                    </div>
                    {errors.domain ? (
                        <p className={errorClass}>{errors.domain}</p>
                    ) : owner ? (
                        <p className={errorClass}>
                            {trans(':domain is already :app’s domain on this machine. Give this one another, or move :app first.', {
                                domain: bareDomain(domain),
                                app: owner,
                            })}
                        </p>
                    ) : null}
                    {!domain ? (
                        <p className={cn('flex items-start gap-1.5', hint)}>
                            <LockKeyhole className="mt-px size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                            <span>
                                {trans('Point a domain at this machine and it gets HTTPS automatically, with a certificate that renews itself.') + ' '}
                                {!offersFree && freeName ? (
                                    <button
                                        type="button"
                                        className="cursor-pointer text-fg-secondary underline decoration-fg-faint underline-offset-2 hover:text-fg-primary"
                                        onClick={() => onDomainChange(freeName)}
                                    >
                                        {trans('No domain yet? Use :address', {
                                            address: freeName,
                                        })}
                                    </button>
                                ) : null}
                            </span>
                        </p>
                    ) : dnsChecking && !dns ? (
                        <p className={cn('flex items-center gap-1.5', hint)} aria-live="polite">
                            <LoaderCircle className="size-3.5 animate-spin" strokeWidth={1.75} aria-hidden="true" />
                            {trans('Checking DNS…')}
                        </p>
                    ) : dns?.cloudflare ? (
                        <CloudflareDnsNote
                            cloudflare={dns.cloudflare}
                            wildcardCloudflare={dns.wildcard?.cloudflare}
                            workspaceSlug={workspaceSlug}
                            machineId={machineId}
                            service={service}
                            domain={dns.domain}
                            wildcard={wildcard}
                            onPointed={(check: Record<string, unknown>) => setDns(check as DomainCheck)}
                        />
                    ) : dns ? (
                        <div
                            className={cn(
                                'flex flex-col gap-2.5 rounded-[10px] border-[0.5px] px-3.5 py-3 text-[12px]/4',
                                dns.status === 'ready' ? 'border-status-live/30 bg-status-live/8' : 'border-status-pending/30 bg-status-pending/8',
                            )}
                            aria-live="polite"
                        >
                            <p className="flex items-start gap-1.5 text-fg-secondary">
                                {dns.status === 'ready' ? (
                                    <CircleCheck className="mt-px size-3.5 shrink-0 text-status-live" strokeWidth={2} aria-hidden="true" />
                                ) : (
                                    <CircleAlert className="mt-px size-3.5 shrink-0 text-status-pending" strokeWidth={2} aria-hidden="true" />
                                )}
                                {dns.status === 'ready' ? (
                                    <span>
                                        <span className="font-ui-mono">{dns.domain}</span>
                                        {' ' + trans('points to this machine. HTTPS is set up as it deploys.')}
                                    </span>
                                ) : dns.status === 'missing' ? (
                                    <span>
                                        {trans('No DNS record for') + ' '}
                                        <span className="font-ui-mono">{dns.domain}</span>
                                        {' ' + trans('yet. Add this one where you manage the domain:')}
                                    </span>
                                ) : dns.status === 'proxied' ? (
                                    <span>
                                        {trans(
                                            'It’s behind Cloudflare’s proxy, which blocks the certificate. Set the record to DNS only (grey cloud):',
                                        )}
                                    </span>
                                ) : (
                                    <span>
                                        {trans('It points to :value, not this machine. Change the record to:', {
                                            value: dns.found.join(', '),
                                        })}
                                    </span>
                                )}
                            </p>
                            {dns.status !== 'ready' && dns.record ? (
                                <>
                                    <dl className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-3 py-2 font-ui-mono text-[12px]/5">
                                        <dt className="text-fg-faint">{trans('Type')}</dt>
                                        <dd className="col-span-2">{dns.record.type}</dd>
                                        <dt className="text-fg-faint">{trans('Name')}</dt>
                                        <dd className="col-span-2 truncate">{dns.record.name}</dd>
                                        <dt className="text-fg-faint">{trans('Value')}</dt>
                                        <dd className="truncate">{dns.record.value}</dd>
                                        <button
                                            type="button"
                                            className={iconButton}
                                            aria-label={trans('Copy the IP address')}
                                            onClick={() => void copy('dns', dns.record!.value)}
                                        >
                                            {copied === 'dns' ? (
                                                <Check className="mi-pop size-3.5 text-status-live" strokeWidth={2.25} />
                                            ) : (
                                                <Copy className="mi-copy size-3.5" strokeWidth={1.75} />
                                            )}
                                        </button>
                                    </dl>
                                    <div className="flex items-center justify-between gap-3">
                                        <span className="text-fg-muted">
                                            {trans('You can deploy now. HTTPS starts once the record points here, which can take a few minutes.')}
                                        </span>
                                        <DashButton
                                            size="sm"
                                            loading={dnsChecking}
                                            label={dnsChecking ? trans('Checking…') : trans('Check again')}
                                            onClick={() => void checkDomain()}
                                        />
                                    </div>
                                </>
                            ) : null}
                        </div>
                    ) : null}

                    {canChooseProxy && (showsDomain ? !!domain : mode === 'free') ? (
                        <div className="mt-1 flex flex-col gap-1.5">
                            <label htmlFor="deploy-proxy" className={label}>
                                {trans('Reverse proxy')}
                            </label>
                            <SelectMenu<Proxy> id="deploy-proxy" value={chosenProxy} options={proxyOptions} className={select} onValueChange={(value) => onProxyChange(value)} />
                            {chosenProxy === 'none' ? (
                                <p className={hint}>
                                    {trans(
                                        'ServerOS won’t install or start a reverse proxy, or stop the one already on this machine. Point your tunnel or proxy at the app’s port.',
                                    )}
                                </p>
                            ) : chosenProxy !== currentProxy ? (
                                <p className={hint}>
                                    {trans(
                                        'This machine uses :from now. Deploying moves every site on it to :to and stops :from, since only one of them can use ports 80 and 443.',
                                        {
                                            from: PROXY_NAMES[currentProxy],
                                            to: PROXY_NAMES[chosenProxy],
                                        },
                                    )}
                                </p>
                            ) : null}
                            {errors.proxy ? <p className={errorClass}>{errors.proxy}</p> : null}
                        </div>
                    ) : errors.proxy ? (
                        <p className={errorClass}>{errors.proxy}</p>
                    ) : null}
                    {domain && canChooseHttps && chosenProxy !== 'none' ? (
                        <label className="mt-1 flex cursor-pointer items-start gap-2.5 text-[13px]/5 select-none">
                            <DashCheckbox value={https} onValueChange={onHttpsChange} className="mt-[3px]" label={trans('Serve over HTTPS')} />
                            <span className="flex flex-col gap-0.5">
                                <span className="text-fg-primary">{trans('Serve over HTTPS')}</span>
                                <span className={hint}>
                                    {https
                                        ? trans(':proxy gets a certificate and sends HTTP to HTTPS, as soon as the domain points here.', {
                                              proxy: PROXY_NAMES[chosenProxy],
                                          })
                                        : trans('Plain HTTP, no certificate. For when a CDN or proxy in front does HTTPS.')}
                                </span>
                            </span>
                        </label>
                    ) : null}
                    {errors.https ? <p className={errorClass}>{errors.https}</p> : null}
                    {domain && chosenProxy !== 'none' ? (
                        <label className="mt-1 flex cursor-pointer items-start gap-2.5 text-[13px]/5 select-none">
                            <DashCheckbox value={wildcard} onValueChange={onWildcardChange} className="mt-[3px]" label={trans('Allow wildcard subdomains')} />
                            <span className="flex flex-col gap-0.5">
                                <span className="text-fg-primary">{trans('Allow wildcard subdomains')}</span>
                                <span className={hint}>
                                    {trans(
                                        chosenProxy === 'caddy' && https
                                            ? 'Every subdomain, like tenant.:domain, is served by this app and gets its own certificate the first time it’s visited. No DNS provider needed.'
                                            : 'Every subdomain, like tenant.:domain, is served by this app over plain HTTP: a certificate for every subdomain needs Caddy.',
                                        { domain: bareDomain(domain) || 'example.com' },
                                    )}
                                </span>
                            </span>
                        </label>
                    ) : null}
                    {errors.wildcard ? <p className={errorClass}>{errors.wildcard}</p> : null}
                    {wildcard && dns?.wildcard && !dns.wildcard.cloudflare && dns.wildcard.status !== 'ready' && dns.wildcard.record ? (
                        <p className="text-[12px]/4 text-fg-muted" aria-live="polite">
                            {dns.wildcard.status === 'proxied'
                                ? trans('Subdomains are behind Cloudflare’s proxy, which blocks their certificates. Set it to DNS only:')
                                : trans('Subdomains need a record too:')}{' '}
                            <span className="font-ui-mono text-fg-primary">
                                {dns.wildcard.record.type} {dns.wildcard.record.name} → {dns.wildcard.record.value}
                            </span>
                        </p>
                    ) : null}
                </>
            ) : errors.domain ? (
                <p className={errorClass}>{errors.domain}</p>
            ) : null}
        </div>
    );
}
