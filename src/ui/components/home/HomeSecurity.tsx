/** resources/js/components/home/HomeSecurity.vue */
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import HomeGraph from '@/ui/components/home/HomeGraph';
import type { GraphChip } from '@/ui/components/home/HomeGraph';
import type { HomeSecurity as Security } from '@/ui/components/home/home';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import updatesRoutes from '@/ui/routes/workspace/updates';

export default function HomeSecurity({ security }: { security: Security }) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;
    const updatesHref = onWorkspace(updatesRoutes.index(slug)).url;

    const meta = (() => {
        const { critical, high, updates, checkedAt } = security;
        if (critical > 0) {
            return { text: trans(':count critical', { count: String(critical) }), tone: 'text-status-down' };
        }
        if (high > 0) {
            return { text: trans(':count high', { count: String(high) }), tone: 'text-[#b7791f] dark:text-[#f5a833]' };
        }
        if (updates > 0) {
            return { text: trans(':count waiting', { count: String(updates) }), tone: '' };
        }

        return { text: checkedAt ? trans('up to date') : trans('not checked yet'), tone: '' };
    })();

    const severities: Record<string, string> = {
        critical: trans('critical'),
        high: trans('high'),
        medium: trans('medium'),
        low: trans('low'),
        unknown: trans('unrated'),
    };

    const center: GraphChip & { dot?: 'red' | 'amber' | null } = (() => {
        const { package: name, severity, checkedAt } = security;
        if (name) {
            return {
                key: 'package',
                label: name,
                icon: 'package-fill',
                href: updatesHref,
                dot: severity === 'critical' || severity === 'high' ? 'red' : severity === 'medium' ? 'amber' : null,
            };
        }

        return { key: 'state', label: checkedAt ? trans('Up to date') : trans('Not checked'), icon: 'lock-fill', href: updatesHref };
    })();

    const right: GraphChip[] = (() => {
        const chips: GraphChip[] = security.machines.map((machine) => ({
            key: machine.id,
            label: machine.name,
            icon: 'machines-fill',
            href: onWorkspace(machinesRoutes.show({ workspace: slug, machine: machine.id })).url,
        }));
        if (security.package && security.affected > chips.length) {
            const kept = chips.slice(0, chips.length - 1);

            return [
                ...kept,
                {
                    key: 'more',
                    label: trans('+:count more', { count: String(security.affected - kept.length) }),
                    icon: 'machines-fill',
                    href: updatesHref,
                },
            ];
        }

        return chips;
    })();

    function waiting(updates: number): string {
        if (updates === 0) return '';

        return updates === 1 ? trans('1 security update is waiting.') : trans(':count security updates are waiting.', { count: String(updates) });
    }

    const summary = (() => {
        const { package: name, cves, severity, updates, checkedAt } = security;
        if (name && cves > 0) {
            const found =
                cves === 1
                    ? trans('1 :severity CVE in :package.', { severity: severities[severity ?? 'unknown'], package: name })
                    : trans(':count :severity CVEs in :package.', { count: String(cves), severity: severities[severity ?? 'unknown'], package: name });

            return [found, waiting(updates)].filter(Boolean).join(' ');
        }
        if (updates > 0) return waiting(updates);

        return checkedAt ? trans('No security updates waiting.') : trans('Updates haven’t been checked yet.');
    })();

    const graphLabel = security.package
        ? trans(':package on :machines', { package: security.package, machines: security.machines.map((m) => m.name).join(', ') })
        : summary;

    return (
        <DashTray icon="lock-fill" title={trans('Security')} meta={<span className={meta.tone}>{meta.text}</span>}>
            <div className="flex justify-center overflow-hidden">
                <HomeGraph center={center} right={right} rightGap={100} label={graphLabel} />
            </div>
            <div className="flex items-center gap-3 border-t-[0.5px] border-[#e3e3e3] py-3 pr-3 pl-4 dark:border-[#2a2a2a]">
                <p className="min-w-0 grow text-[13px]/5 tracking-[-0.005em] text-fg-secondary">{summary}</p>
                <DashButton size="sm" href={updatesHref} label={security.package ? trans('Review') : trans('Open')} />
            </div>
        </DashTray>
    );
}
