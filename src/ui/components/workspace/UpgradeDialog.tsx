import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import AppButton from '@/ui/components/workspace/AppButton';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { monthlyPrice, planNames, planRows } from '@/ui/lib/planLocks';
import type { LockedPlan, PlanKey, Pricing } from '@/ui/lib/planLocks';
import { cn } from '@/ui/lib/utils';
import type { Workspace } from '@/ui/types';

export default function UpgradeDialog({
    open = false,
    onOpenChange,
    feature,
    plan = 'pro',
}: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    feature: string;
    plan?: LockedPlan;
}) {
    const upgrade = useUpgradeLink();
    const page = usePage<{ workspace: Workspace; pricing?: Pricing | null }>();
    const value = page.props.workspace.billing.plan;
    const current: PlanKey | null = value === 'starter' || value === 'pro' || value === 'business' ? value : null;
    const price = monthlyPrice(page.props.pricing, plan);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                <div className="flex flex-col gap-1 px-5 pt-5 pb-4">
                    <DialogTitle className="text-base/6 font-semibold">{' ' + trans('Upgrade to :value', { value: planNames[plan] })}</DialogTitle>
                    <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                        {(price
                            ? trans(':feature come with :valueValue, :value2 a month.', {
                                  feature,
                                  valueValue: planNames[plan],
                                  value2: price,
                              })
                            : trans(':feature come with :value', {
                                  feature,
                                  value: planNames[plan],
                              }) + '.') + ' '}
                    </DialogDescription>
                </div>

                <table className="w-full border-y border-(--ds-divider) text-[13px]/5">
                    <thead>
                        <tr className="text-xs/4 text-(--ds-text-muted)">
                            <th className="px-5 py-2 text-left font-normal"></th>
                            {current ? <th className="px-3 py-2 text-left font-normal">{trans(':value (now)', { value: planNames[current] }) + ' '}</th> : null}
                            <th className="px-5 py-2 text-left font-medium text-(--ds-text)">{planNames[plan]}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {planRows.map((row) => (
                            <tr key={row.label} className="border-t border-(--ds-divider)">
                                <td className="px-5 py-2 text-(--ds-text-muted)">{row.label}</td>
                                {current ? <td className="px-3 py-2 text-(--ds-text-secondary)">{row.values[current]}</td> : null}
                                <td className={cn('px-5 py-2', current && row.values[current] !== row.values[plan] ? 'font-medium text-(--ds-text)' : 'text-(--ds-text-secondary)')}>
                                    {row.values[plan]}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>

                <div className="flex items-center justify-between gap-3 px-5 py-4">
                    <span className="text-xs/4 text-(--ds-text-muted)">{' ' + trans('Already paying? You’re charged the difference.') + ' '}</span>
                    <div className="flex gap-2">
                        <AppButton variant="quiet" onClick={() => onOpenChange?.(false)}>
                            {' ' + trans('Not now') + ' '}
                        </AppButton>
                        {upgrade ? (
                            <AppButton variant="primary" href={upgrade.href}>
                                {' ' + trans('Upgrade') + ' '}
                            </AppButton>
                        ) : null}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
