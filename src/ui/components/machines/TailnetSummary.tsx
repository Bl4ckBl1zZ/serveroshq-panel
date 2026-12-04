/** resources/js/components/machines/TailnetSummary.vue */
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { MachineTailnet } from '@/ui/components/integrations/tailscale';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';

async function copy(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        toast.success(trans('Copied.'));
    } catch {
        toast.error(trans('Couldn’t copy. Select it and copy it yourself.'));
    }
}

export default function TailnetSummary({ device, settingsUrl = null }: { device: NonNullable<MachineTailnet['device']>; settingsUrl?: string | null }) {
    return (
        <section className="flex flex-col gap-2.5" aria-label={trans('On the tailnet')}>
            <div className="flex items-center gap-2">
                <h2 className="min-w-0 flex-1 truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-tertiary">{trans('On the tailnet')}</h2>
                {settingsUrl ? (
                    <Link
                        href={`${settingsUrl}#tailscale`}
                        className="flex h-[26px] items-center gap-1 rounded-[7px] border-[0.5px] border-edge-control bg-surface-control pr-[7px] pl-[9px] text-[12px]/4 font-medium text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                    >
                        {trans('Settings')}
                        <FilledIcon name="chevron-right" className="text-fg-muted" />
                    </Link>
                ) : null}
            </div>
            <div className="flex items-center gap-2.5">
                <BrandLogo name="tailscale" />
                <span className="flex min-w-0 flex-1 flex-col text-[13px]">
                    <button
                        type="button"
                        className="cursor-copy truncate text-left font-ui-mono leading-[18px] font-medium tracking-[-0.01em] text-fg-primary"
                        title={trans('Copy the address')}
                        onClick={() => void copy(device.address ?? device.name)}
                    >
                        {device.address ?? '–'}
                    </button>
                    <button type="button" className="cursor-copy truncate text-left leading-5 text-fg-tertiary" title={trans('Copy the tailnet name')} onClick={() => void copy(device.name)}>
                        {device.name}
                    </button>
                </span>
                <span
                    className={cn('size-1.5 shrink-0 rounded-full', device.online ? 'bg-status-live' : 'bg-status-stopped')}
                    title={device.online ? trans('Connected') : trans('Not connected')}
                />
            </div>
        </section>
    );
}
