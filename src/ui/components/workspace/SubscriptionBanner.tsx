'use client';

/** resources/js/components/workspace/SubscriptionBanner.vue */
import { Check, X } from 'lucide-react';
import { useState } from 'react';
import { useDashboardDesign } from '@/ui/composables/useDashboardDesign';
import { dismissSubscriptionNotice, useSubscriptionNotice } from '@/ui/composables/useSubscriptionNotice';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { SolarCopy as Copy } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import type { SharedProps, Workspace, WorkspaceAccess } from '@/ui/types';

export default function SubscriptionBanner() {
    const page = usePage<SharedProps & { workspace: Workspace; workspaceAccess: WorkspaceAccess | null }>();

    const message = useSubscriptionNotice();
    // The new dashboard: the notice sits on the ground like the top bar, with the site's pixels.
    const { isNew } = useDashboardDesign();
    const upgrade = useUpgradeLink();

    const [copied, setCopied] = useState(false);

    async function copyCode(code: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
        } catch {
            // no clipboard: nothing to show
        }
    }

    const billingHref = (() => {
        if (message?.href) return message.href;
        if (!upgrade) return null;
        const url = upgrade.href;

        return message?.choose ? `${url}${url.includes('?') ? '&' : '?'}choose=${encodeURIComponent(message.choose)}` : url;
    })();

    const canManageBilling = page.props.workspaceAccess?.permissions.includes('manage-billing') ?? false;

    if (!message) {
        return null;
    }

    return (
        <div
            className={cn(
                'flex min-h-11 shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-1.5 font-ui text-[13px]/5',
                isNew
                    ? 'border-b-[0.5px] border-edge-strong/60 bg-surface-ground text-fg-secondary'
                    : message.tone === 'brand'
                      ? 'bg-[linear-gradient(90deg,#1621D1,#2B45E3)] text-white'
                      : message.tone === 'urgent'
                        ? 'bg-(--ds-amber-bg) text-(--ds-amber-strong)'
                        : 'bg-(--ds-panel) text-(--ds-text-secondary)',
            )}
            style={
                message.image && !isNew
                    ? {
                          backgroundImage: `linear-gradient(rgb(10 16 110 / .35), rgb(10 16 110 / .35)), url("${message.image.replace(/["\\\n\r]/g, (c) => encodeURIComponent(c))}")`,
                          backgroundSize: 'cover',
                          backgroundPosition: 'center 62%',
                      }
                    : undefined
            }
            role="status"
        >
            {isNew ? (
                <span className="flex shrink-0 gap-[3px]" aria-hidden="true">
                    <i className="size-[5px] rounded-[1px] bg-[#ff7cc4]" />
                    <i className="size-[5px] rounded-[1px] bg-[#b072ff]" />
                    <i className="size-[5px] rounded-[1px] bg-[#5fa6ff]" />
                </span>
            ) : null}
            <span>{message.text}</span>
            {message.promo && canManageBilling ? (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                    {' ' + trans('Use')}
                    <button
                        type="button"
                        className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] border border-(--ds-border) bg-(--ds-panel) px-1.5 py-px font-ui-mono text-[12px]/4.5 font-medium text-(--ds-text) transition-colors hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                        aria-label={
                            copied
                                ? trans('Code copied')
                                : trans('Copy the code :code', {
                                      code: String(message.promo.code),
                                  })
                        }
                        onClick={() => void copyCode(message.promo!.code)}
                    >
                        {message.promo.code}
                        {copied ? <Check className="size-3" strokeWidth={2.4} /> : <Copy className="size-3 opacity-60" strokeWidth={2} />}
                    </button>
                    {trans('for :offer.', { offer: message.promo.offer }) + ' '}
                </span>
            ) : null}
            {message.external && message.href ? (
                <a
                    href={message.href}
                    target={message.newTab ? '_blank' : undefined}
                    rel={message.newTab ? 'noopener' : undefined}
                    className={
                        message.tone === 'brand' && !isNew
                            ? 'inline-flex h-7 items-center rounded-md bg-white px-2.5 text-[13px] font-medium text-[#1621D1] shadow-[0_1px_2px_rgb(0_0_0/.2)] transition-colors hover:bg-white/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white'
                            : appButtonClasses('primary', 'sm')
                    }
                >
                    {message.action}
                </a>
            ) : billingHref && (canManageBilling || message.href) ? (
                <Link href={billingHref} className={appButtonClasses(isNew || message.tone === 'urgent' ? 'primary' : 'secondary', 'sm')}>
                    {message.action}
                </Link>
            ) : !canManageBilling ? (
                <span className="text-(--ds-text-muted)">{' ' + trans('Ask your workspace owner to choose a plan.') + ' '}</span>
            ) : null}
            {message.dismissible ? (
                <button
                    type="button"
                    className={cn(
                        'flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2',
                        message.tone === 'brand' && !isNew
                            ? 'text-white/70 hover:bg-white/10 hover:text-white focus-visible:outline-white'
                            : 'text-(--ds-text-faint) hover:bg-(--ds-hover) hover:text-(--ds-text) focus-visible:outline-(--ds-ring)',
                    )}
                    aria-label={message.dismissLabel ?? (message.dismiss ? trans('Hide') : trans('Hide until tomorrow'))}
                    title={message.dismissLabel ?? (message.dismiss ? trans('Hide') : trans('Hide until tomorrow'))}
                    onClick={() => (message.dismiss ? message.dismiss() : dismissSubscriptionNotice(page.props.workspace.id))}
                >
                    <X className="size-3.5" strokeWidth={2} />
                </button>
            ) : null}
        </div>
    );
}
