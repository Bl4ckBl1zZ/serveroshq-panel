/** resources/js/components/integrations/CloudflareDnsNote.vue */
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import type { CloudflareCheck } from '@/ui/components/integrations/cloudflare';
import { answerError, managedHere, sendJson } from '@/ui/components/integrations/cloudflare';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';

type Props = {
    cloudflare: CloudflareCheck;
    workspaceSlug: string;
    machineId: number;
    service: string;
    domain: string;
    wildcard?: boolean;
    wildcardCloudflare?: CloudflareCheck | null;
    onPointed?: (check: Record<string, unknown>) => void;
};

export default function CloudflareDnsNote({ cloudflare, workspaceSlug, machineId, service, domain, wildcard, wildcardCloudflare, onPointed }: Props) {
    const [proxied, setProxied] = useState(cloudflare.record?.proxied ?? false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const record = cloudflare.record;
    const done = managedHere(record) && (!wildcard || !wildcardCloudflare || managedHere(wildcardCloudflare.record));
    const failure =
        error ??
        (record?.status === 'failed' ? record.error : null) ??
        (wildcard && wildcardCloudflare?.record?.status === 'failed' ? wildcardCloudflare.record.error : null);
    const elsewhere = record && !record.here && record.status === 'active' ? record : null;

    async function point(): Promise<void> {
        if (busy || !service) return;
        setBusy(true);
        setError(null);
        try {
            const answer = await sendJson(
                'POST',
                onWorkspace(
                    machinesRoutes.domainDns({
                        workspace: workspaceSlug,
                        machine: machineId,
                    }),
                ).url,
                {
                    domain,
                    wildcard: !!wildcard,
                    service,
                    proxied: cloudflare.forced ? true : proxied,
                },
            );
            if (answer.ok) {
                onPointed?.(answer.data);
            } else {
                if (answer.data.cloudflare) onPointed?.(answer.data);
                setError(answerError(answer, trans('Cloudflare didn’t take the change.')));
            }
        } catch {
            setError(trans('Cloudflare didn’t take the change.'));
        } finally {
            setBusy(false);
        }
    }

    return (
        <div
            className={cn(
                'flex flex-col gap-2.5 rounded-[10px] border-[0.5px] px-3.5 py-3 text-[12px]/4',
                done && !failure ? 'border-status-live/30 bg-status-live/8' : failure ? 'border-status-pending/30 bg-status-pending/8' : 'border-edge-field bg-surface-field',
            )}
            aria-live="polite"
        >
            <p className="flex items-start gap-1.5 text-fg-secondary">
                {done && !failure ? (
                    <CircleCheck className="mt-px size-3.5 shrink-0 text-status-live" strokeWidth={2} aria-hidden="true" />
                ) : failure ? (
                    <CircleAlert className="mt-px size-3.5 shrink-0 text-status-pending" strokeWidth={2} aria-hidden="true" />
                ) : (
                    <BrandLogo name="cloudflare" size={14} className="mt-px" />
                )}
                {failure ? (
                    <span>{failure}</span>
                ) : done ? (
                    <span>
                        {record?.proxied
                            ? trans('DNS managed by Cloudflare: :domain points here, through Cloudflare’s proxy.', { domain })
                            : trans('DNS managed by Cloudflare: :domain points here.', { domain })}
                    </span>
                ) : elsewhere ? (
                    <span>
                        {trans('ServerOS points :domain at :app on :machine at Cloudflare now.', {
                            domain,
                            app: elsewhere.app,
                            machine: elsewhere.machine ?? '',
                        })}
                    </span>
                ) : (
                    <span>
                        {trans(':domain is in your Cloudflare account :account. ServerOS points it here as it deploys, or now.', {
                            domain,
                            account: cloudflare.account,
                        })}
                    </span>
                )}
            </p>
            {record?.warning && done ? <p className="text-fg-muted">{record.warning}</p> : null}
            {!done || failure ? (
                <>
                    {!cloudflare.canPoint ? (
                        <p className="text-fg-muted">{trans('ServerOS doesn’t know a public address for this machine, so it can’t point the domain here.')}</p>
                    ) : (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                            <DashButton
                                size="sm"
                                label={elsewhere ? trans('Point it here instead') : trans('Point it here')}
                                loading={busy}
                                disabled={!service}
                                onClick={point}
                            />
                            {!cloudflare.forced ? (
                                <label className="flex cursor-pointer items-center gap-2 text-fg-secondary select-none">
                                    <DashCheckbox value={proxied} onValueChange={setProxied} label={trans('Proxied through Cloudflare')} />
                                    {trans('Proxied through Cloudflare')}
                                </label>
                            ) : null}
                        </div>
                    )}
                    {cloudflare.canPoint && !cloudflare.forced ? (
                        <p className="text-fg-muted">
                            {trans(
                                'Proxied hides this machine’s address, but the machine can’t get its own HTTPS certificate through it. Leave it off unless Cloudflare does HTTPS for you.',
                            )}
                        </p>
                    ) : cloudflare.forced ? (
                        <p className="text-fg-muted">
                            {trans('This machine serves its apps through a Cloudflare Tunnel, so the record is a proxied CNAME to the tunnel.')}
                        </p>
                    ) : null}
                </>
            ) : null}
        </div>
    );
}
