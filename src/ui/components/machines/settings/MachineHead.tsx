/** resources/js/components/machines/settings/MachineHead.vue */
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTab from '@/ui/components/dash/DashTab';
import DashTabs from '@/ui/components/dash/DashTabs';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { systemName } from '@/ui/components/machines/machineFormat';
import { environmentLabels } from '@/ui/components/machines/machines';
import type { Machine } from '@/ui/components/machines/machines';
import { trans } from '@/ui/lib/i18n';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';

export default function MachineHead({ machine, workspaceSlug, settingsUrl, updatesWaiting }: { machine: Machine; workspaceSlug: string; settingsUrl: string; updatesWaiting?: number }) {
    const machineBase = onWorkspace(
        machinesRoutes.show({
            workspace: workspaceSlug,
            machine: machine.id!,
        }),
    ).url;

    const tabs: { key: string; label: string; icon: FilledIconName; href: string }[] = [
        { key: 'overview', label: trans('Overview'), icon: 'monitors-fill', href: `${machineBase}/overview` },
        { key: 'readme', label: trans('Readme'), icon: 'docs-fill', href: `${machineBase}/readme` },
        { key: 'services', label: trans('Services'), icon: 'layers-fill', href: `${machineBase}/services` },
        { key: 'system-updates', label: trans('Updates'), icon: 'update-fill', href: `${machineBase}/system-updates` },
        { key: 'backups', label: trans('Backups'), icon: 'activity-fill', href: `${machineBase}/backups` },
        { key: 'firewall', label: trans('Firewall'), icon: 'settings-fill', href: `${machineBase}/firewall` },
        { key: 'access', label: trans('Access'), icon: 'key-fill', href: `${machineBase}/access` },
        { key: 'terminal', label: trans('Terminal'), icon: 'terminal-fill', href: `${machineBase}/terminal` },
    ];

    const status = ((): { status: DashStatus; label: string } => {
        if (machine.maintenance) return { status: 'pending', label: trans('In maintenance') };
        if (machine.setup)
            return {
                status: 'deploying',
                label: {
                    connecting: trans('Connecting'),
                    discovering: trans('Discovering'),
                    securing: trans('Securing'),
                }[machine.setup],
            };
        switch (machine.connection) {
            case 'online':
            case 'demo':
                return { status: 'live', label: trans('Live') };
            case 'degraded':
                return { status: 'pending', label: trans('Delayed') };
            case 'connecting':
                return { status: 'deploying', label: trans('Connecting') };
            default:
                return { status: 'down', label: trans('Offline') };
        }
    })();

    const chips = (() => {
        const region = machine.region ?? machine.facts?.hosting?.region ?? null;

        return [
            { key: 'env', label: environmentLabels[machine.environment] },
            {
                key: 'provider',
                label: [machine.provider === 'Other' ? trans('Other') : machine.provider, region].filter(Boolean).join(' · '),
                logo: machine.provider,
            },
            { key: 'os', label: systemName(machine, true) },
        ].filter((chip): chip is { key: string; label: string; logo?: string } => Boolean(chip.label));
    })();

    return (
        <>
            <div className="flex flex-wrap items-center gap-3 px-6 pt-5 pb-4">
                {machine.iconUrl ? <img src={machine.iconUrl} alt="" className="size-7 shrink-0 rounded-[7px] border-[0.5px] border-edge-card object-cover" /> : null}
                <h1 className="min-w-0 truncate text-[20px]/7 font-medium tracking-[-0.02em] text-fg-primary">{machine.name}</h1>
                <StatusBadge status={status.status} label={status.label} />
                <span className="grow" />
                {chips.map((chip) => (
                    <span
                        key={chip.key}
                        className="flex h-[26px] items-center gap-1.5 rounded-full border-[0.5px] border-[#dcdcdc] bg-[#f4f4f4] px-2.5 text-[12px]/4 font-medium tracking-[-0.005em] whitespace-nowrap text-fg-secondary dark:border-[#303030] dark:bg-[#202020]"
                    >
                        {chip.logo ? <BrandLogo name={chip.logo} size={12} /> : null}
                        {chip.label}
                    </span>
                ))}
            </div>

            {/* Vue put data-machine-tabs on it; DashTabs passes className only, so the page finds it by class (as MachineShow does). */}
            <DashTabs className="machine-tabs">
                {tabs.map((item) => (
                    <span key={item.key} className="relative">
                        <DashTab label={item.label} icon={item.icon} href={item.href} />
                        {item.key === 'system-updates' && updatesWaiting ? (
                            <span
                                className="pointer-events-none absolute top-[11.5px] left-[20.5px] size-[9px] rounded-full border-[1.5px] border-surface-main bg-status-deploying"
                                aria-label={trans(':count updates waiting', {
                                    count: String(updatesWaiting),
                                })}
                            />
                        ) : null}
                    </span>
                ))}
                <DashTab label={trans('Settings')} icon="settings-fill" href={settingsUrl} active />
            </DashTabs>
        </>
    );
}
