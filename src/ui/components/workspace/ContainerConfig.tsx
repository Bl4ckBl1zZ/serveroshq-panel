/** resources/js/components/workspace/ContainerConfig.vue */
import { Check } from 'lucide-react';
import { useState } from 'react';
import AppButton from '@/ui/components/workspace/AppButton';
import { jobReason } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { SolarCopy as Copy, SolarRotateCw as RotateCw } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';

type Props = {
    job: {
        state: string;
        result: Record<string, unknown> | null;
        error: { message?: string } | null;
    } | null;
    canLoad: boolean;
    unavailable: string | null;
    loading: boolean;
    onLoad?: () => void;
};

type Json = Record<string, unknown>;

const heading = 'text-[13px]/5 font-medium text-(--ds-text)';
const row = 'grid gap-x-4 gap-y-0.5 border-b border-(--ds-divider) py-2 last:border-b-0 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]';

export default function ContainerConfig({ job, canLoad, unavailable, loading, onLoad }: Props) {
    const running = loading || ['queued', 'accepted', 'running'].includes(job?.state ?? '');
    const inspect = (() => {
        const value = job?.result?.inspect;

        return value && typeof value === 'object' ? (value as Json) : null;
    })();
    const failed = job && ['failed', 'stale', 'cancelled'].includes(job.state) ? jobReason(job.error, trans('Couldn’t read it.')) : null;

    function at(path: string[]): unknown {
        let value: unknown = inspect;
        for (const key of path) {
            value = value && typeof value === 'object' ? (value as Json)[key] : undefined;
        }

        return value;
    }

    const networks = Object.entries((at(['NetworkSettings', 'Networks']) as Json) ?? {}).map(([name, raw]) => {
        const n = (raw ?? {}) as Json;
        const aliases = Array.isArray(n.Aliases) ? (n.Aliases as string[]) : [];

        return {
            name,
            ip: (n.IPAddress as string) || '',
            gateway: (n.Gateway as string) || '',
            aliases,
        };
    });

    const ports = Object.entries((at(['NetworkSettings', 'Ports']) as Json) ?? {}).map(([port, raw]) => ({
        port,
        published: Array.isArray(raw) ? (raw as Json[]).map((b) => [b.HostIp, b.HostPort].filter(Boolean).join(':')) : [],
    }));

    const mounts = ((at(['Mounts']) as Json[]) ?? []).map((m) => ({
        type: String(m.Type ?? ''),
        source: String(m.Name ?? m.Source ?? ''),
        destination: String(m.Destination ?? ''),
        readOnly: m.RW === false,
    }));

    const labels = Object.entries((at(['Config', 'Labels']) as Json) ?? {})
        .map(([key, value]) => ({ key, value: String(value ?? '') }))
        .sort((a, b) => a.key.localeCompare(b.key));

    const envNames = ((at(['Config', 'Env']) as string[]) ?? []).map((entry) => entry.split('=')[0]);

    const json = inspect ? JSON.stringify(inspect, null, 2) : '';

    const [copied, setCopied] = useState(false);
    async function copy(): Promise<void> {
        try {
            await navigator.clipboard.writeText(json);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            toast.error(trans('Could not copy. Select the JSON and copy it.'));
        }
    }

    return (
        <section className="ds-tile flex flex-col font-ui text-[13px]/5">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-(--ds-divider) px-5 py-4">
                <div className="flex flex-col gap-0.5">
                    <h3 className="text-sm/5 font-semibold">{trans('Container config')}</h3>
                    <p className="text-(--ds-text-muted)">{trans('What docker inspect shows, read from the machine. Environment variable values never leave it.')}</p>
                </div>
                <div className="flex items-center gap-2">
                    {inspect ? (
                        <AppButton size="sm" aria-label={trans('Copy JSON')} onClick={() => void copy()}>
                            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                            {trans('Copy JSON')}
                        </AppButton>
                    ) : null}
                    {canLoad ? (
                        <AppButton size="sm" disabled={running} onClick={() => onLoad?.()}>
                            <RotateCw className={running ? 'size-3.5 animate-spin' : 'size-3.5'} />
                            {inspect ? trans('Refresh') : trans('Load')}
                        </AppButton>
                    ) : null}
                </div>
            </header>

            {unavailable ? (
                <p className="px-5 py-4 text-(--ds-text-muted)">{unavailable}</p>
            ) : running && !inspect ? (
                <p className="px-5 py-4 text-(--ds-text-muted)">{trans('Reading it from the machine…')}</p>
            ) : failed && !inspect ? (
                <p className="px-5 py-4 text-(--ds-red)">{failed}</p>
            ) : !inspect ? (
                <p className="px-5 py-4 text-(--ds-text-muted)">{canLoad ? trans('Load it to see networks, ports, mounts and labels.') : trans('The machine needs to be online to read it.')}</p>
            ) : (
                <div className="flex flex-col gap-5 px-5 py-4">
                    {networks.length ? (
                        <div className="flex flex-col">
                            <h4 className={heading}>{trans('Networks')}</h4>
                            {networks.map((n) => (
                                <div key={n.name} className={row}>
                                    <span className="font-ui-mono break-all">{n.name}</span>
                                    <span className="text-(--ds-text-secondary)">
                                        <span className="font-ui-mono">{n.ip || '–'}</span>
                                        {n.aliases.length
                                            ? ' · ' +
                                              trans('aliases :names', {
                                                  names: n.aliases.join(', '),
                                              })
                                            : null}
                                    </span>
                                </div>
                            ))}
                        </div>
                    ) : null}

                    {ports.length ? (
                        <div className="flex flex-col">
                            <h4 className={heading}>{trans('Ports')}</h4>
                            {ports.map((p) => (
                                <div key={p.port} className={row}>
                                    <span className="font-ui-mono">{p.port}</span>
                                    <span className="font-ui-mono break-all text-(--ds-text-secondary)">{p.published.length ? p.published.join(', ') : trans('Not published')}</span>
                                </div>
                            ))}
                        </div>
                    ) : null}

                    {mounts.length ? (
                        <div className="flex flex-col">
                            <h4 className={heading}>{trans('Mounts')}</h4>
                            {mounts.map((m) => (
                                <div key={m.destination} className={row}>
                                    <span className="font-ui-mono break-all">{m.destination}</span>
                                    <span className="font-ui-mono break-all text-(--ds-text-secondary)">
                                        {m.source} <span className="font-ui text-(--ds-text-muted)">{' · ' + m.type + (m.readOnly ? ' · ' + trans('read-only') : '')}</span>
                                    </span>
                                </div>
                            ))}
                        </div>
                    ) : null}

                    {labels.length ? (
                        <div className="flex flex-col">
                            <h4 className={heading}>{trans('Labels')}</h4>
                            {labels.map((l) => (
                                <div key={l.key} className={row}>
                                    <span className="font-ui-mono break-all">{l.key}</span>
                                    <span className="font-ui-mono break-all text-(--ds-text-secondary)">{l.value}</span>
                                </div>
                            ))}
                        </div>
                    ) : null}

                    {envNames.length ? (
                        <div className="flex flex-col gap-1.5">
                            <h4 className={heading}>
                                {trans('Environment')}
                                <span className="font-normal text-(--ds-text-muted)">{' · ' + trans('names only')}</span>
                            </h4>
                            <p className="font-ui-mono break-all text-(--ds-text-secondary)">{envNames.join('  ')}</p>
                        </div>
                    ) : null}

                    <details className="group">
                        <summary className="cursor-pointer text-(--ds-text-secondary) select-none hover:text-(--ds-text)">{trans('Full JSON')}</summary>
                        <pre className="mt-2 max-h-[32rem] overflow-auto rounded-lg border border-(--ds-border) bg-(--ds-row-hover) p-3 font-ui-mono text-xs/5">{json}</pre>
                    </details>
                </div>
            )}
        </section>
    );
}
