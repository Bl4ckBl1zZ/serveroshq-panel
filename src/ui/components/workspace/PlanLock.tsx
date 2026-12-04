/** resources/js/components/workspace/PlanLock.vue */
import { useState } from 'react';
import type { ReactNode } from 'react';
import AppButton from '@/ui/components/workspace/AppButton';
import UpgradeDialog from '@/ui/components/workspace/UpgradeDialog';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { trans } from '@/ui/lib/i18n';
import { planNames } from '@/ui/lib/planLocks';
import type { LockedPlan } from '@/ui/lib/planLocks';
import { SolarLock as Lock } from '@/ui/lib/solarIcons';

export default function PlanLock({
    locked,
    feature,
    plan = 'pro',
    description = '',
    children,
}: {
    locked: boolean;
    feature: string;
    plan?: LockedPlan;
    description?: string;
    children?: ReactNode;
}) {
    const upgrade = useUpgradeLink();
    const [upgrading, setUpgrading] = useState(false);

    if (!locked) return <>{children}</>;

    return (
        <div className="relative isolate">
            <div className="pointer-events-none blur-[1.5px] select-none" aria-hidden="true" inert>
                {children}
            </div>
            <div className="absolute inset-0 z-10 flex items-center justify-center p-4">
                <div className="ds-tile flex w-full max-w-[360px] flex-col gap-3 p-5 shadow-2xl">
                    <div className="flex flex-col gap-1">
                        <h2 className="flex items-center gap-2 text-sm/5 font-semibold">
                            <Lock className="size-3.5 text-(--ds-text-muted)" strokeWidth={2} />
                            {trans(':feature come with :value', {
                                feature,
                                value: planNames[plan],
                            })}
                        </h2>
                        {description ? <p className="text-[13px]/5 text-pretty text-(--ds-text-muted)">{description}</p> : null}
                    </div>
                    <div className="flex justify-end gap-2">
                        {upgrade ? (
                            <AppButton variant="quiet" href={upgrade.href}>
                                {' ' + trans('Compare plans') + ' '}
                            </AppButton>
                        ) : null}
                        <AppButton variant="primary" onClick={() => setUpgrading(true)}>
                            {' ' + trans('Upgrade to :value', { value: planNames[plan] })}
                        </AppButton>
                    </div>
                </div>
            </div>
            <UpgradeDialog open={upgrading} onOpenChange={setUpgrading} feature={feature} plan={plan} />
        </div>
    );
}
