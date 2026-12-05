/** resources/js/pages/workspace/SetupGuide.vue */
import { useRef, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTray from '@/ui/components/dash/DashTray';
import EmptyArt from '@/ui/components/dash/EmptyArt';
import MachineConnector from '@/ui/components/home/MachineConnector';
import type { MachineConnectorHandle } from '@/ui/components/home/MachineConnector';
import RailRow from '@/ui/components/home/RailRow';
import RailSection from '@/ui/components/home/RailSection';
import SetupStep from '@/ui/components/home/SetupStep';
import type { SetupStepResult, SetupStepState } from '@/ui/components/home/SetupStep';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import McpDialog from '@/ui/components/workspace/McpDialog';
import { useAssistant } from '@/ui/composables/useAssistant';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspaceAddress, workspacePath } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import onboardingRoutes from '@/ui/routes/workspace/onboarding';
import settingsRoutes from '@/ui/routes/workspace/settings';
import type { SetupGuide as SetupGuideData, Workspace, WorkspaceAccess } from '@/ui/types';

type Props = {
    workspace: Workspace;
    guide: SetupGuideData;
    hidden: boolean;
    results: Record<string, SetupStepResult>;
    discordUrl: string | null;
};

const groupIcons: Record<string, FilledIconName> = {
    connect: 'machines-fill',
    safe: 'monitors-fill',
    team: 'user-fill',
    plan: 'file-fill',
};

export default function SetupGuide({ workspace, guide, hidden, results, discordUrl }: Props) {
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null; docsUrl: string }>();
    const assistant = useAssistant();

    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;

    const connector = useRef<MachineConnectorHandle>(null);
    const [mcpOpen, setMcpOpen] = useState(false);

    function connect(): void {
        connector.current?.open();
    }

    const steps = guide.groups.flatMap((group) => group.steps.map((step) => ({ ...step, locked: group.locked })));
    const doneCount = steps.filter((step) => step.done).length;
    const complete = steps.length > 0 && doneCount === steps.length;
    const nextKey = steps.find((step) => !step.done && !step.locked)?.key ?? null;

    const numbers = new Map(steps.map((step, index) => [step.key, index + 1]));

    function state(step: { key: string; done: boolean }, locked: string | null): SetupStepState {
        if (step.done) return 'done';
        if (locked) return 'locked';

        return step.key === nextKey ? 'next' : 'todo';
    }

    const words: Record<number, string> = {
        5: trans('Five steps for a new workspace. Do them in any order.'),
        6: trans('Six steps for a new workspace. Do them in any order.'),
        7: trans('Seven steps for a new workspace. Do them in any order.'),
    };
    const counted = words[steps.length] ?? trans(':count steps for a new workspace. Do them in any order.', { count: String(steps.length) });

    const labels: Record<string, { next: string; todo: string }> = {
        machine: { next: trans('Connect a machine'), todo: trans('Connect') },
        service: { next: trans('Deploy a service'), todo: trans('Deploy') },
        monitor: { next: trans('Add a monitor'), todo: trans('Add') },
        backups: { next: trans('Set up backups'), todo: trans('Set up') },
        members: { next: trans('Invite a teammate'), todo: trans('Invite') },
        security: { next: trans('Turn on two-factor'), todo: trans('Turn on') },
        plan: { next: trans('See plans'), todo: trans('See plans') },
    };

    function label(key: string, kind: 'next' | 'todo'): string {
        return labels[key]?.[kind] ?? trans('Open');
    }

    const days = workspace.billing.trialDaysLeft;
    const trialMeta =
        !workspace.billing.onTrial || days === null ? null : days === 1 ? trans('1 day left on your trial') : trans(':count days left on your trial', { count: String(days) });

    const destinations = [
        { key: 'r2', label: trans('Cloudflare R2'), logo: 'cloudflare' },
        { key: 'b2', label: trans('Backblaze B2'), logo: 'backblaze' },
        { key: 'machine', label: trans('Another machine'), logo: null },
    ];

    const destinationsHref = workspacePath('/backups/destinations');

    const [toggling, setToggling] = useState(false);

    function toggleGuide(): void {
        setToggling(true);
        const options = {
            preserveScroll: true,
            // `hidden` is from before the request: hidden means it was just brought back.
            onSuccess: () => toast.success(hidden ? trans('The setup guide is back.') : trans('The setup guide is hidden.')),
            onFinish: () => setToggling(false),
        };

        if (hidden) {
            router.delete(onWorkspace(onboardingRoutes.resume(workspace.slug)).url, options);
        } else {
            router.post(onWorkspace(onboardingRoutes.dismiss(workspace.slug)).url, {}, options);
        }
    }

    function soon(what: string): void {
        toast.info(trans(':what is coming soon.', { what }));
    }

    const machinesHref = onWorkspace(machinesRoutes.index(workspace.slug)).url;

    return (
        <>
            <Head title={trans('Setup guide')} />

            <DashHeader
                crumbs={[{ label: trans('Setup guide') }]}
                actions={!complete ? <DashButton label={hidden ? trans('Show the guide') : trans('Hide the guide')} loading={toggling} onClick={toggleGuide} /> : undefined}
            />

            <div className="grid min-h-full xl:grid-cols-[minmax(0,1fr)_316px]">
                <div className="flex min-w-0 flex-col gap-3 px-6 pt-7 pb-8">
                    <div className="flex flex-col gap-4 pb-2">
                        <div className="flex flex-col gap-1">
                            <h1 className="text-[20px]/7 font-medium tracking-[-0.015em] text-fg-primary">{trans('Setup guide')}</h1>
                            <p className="text-[13px]/5 text-fg-tertiary">
                                {complete
                                    ? trans('All done. Your workspace is set up.')
                                    : hidden
                                      ? trans('The sidebar no longer counts these steps. Your progress is still here.')
                                      : counted}
                            </p>
                        </div>
                        <div className="flex items-center gap-3">
                            <div
                                className="flex min-w-0 grow items-center gap-1"
                                role="progressbar"
                                aria-valuemin={0}
                                aria-valuemax={steps.length}
                                aria-valuenow={doneCount}
                                aria-label={trans('Setup progress')}
                            >
                                {steps.map((step) => (
                                    <span
                                        key={step.key}
                                        className={cn('h-1 min-w-px grow rounded-[2px] transition-colors duration-300', step.done ? 'bg-status-live' : 'bg-edge-field')}
                                    />
                                ))}
                            </div>
                            <span className="shrink-0 text-[13px]/5 font-medium text-fg-secondary tabular-nums">
                                {trans(':done of :total done', { done: String(doneCount), total: String(steps.length) })}
                            </span>
                        </div>
                    </div>

                    {guide.groups.map((group) => (
                        <DashTray
                            key={group.key}
                            icon={groupIcons[group.key] ?? 'setup-fill'}
                            title={group.title}
                            panelClass="pt-3"
                            meta={
                                <span className="text-fg-tertiary tabular-nums">
                                    {trans(':done of :total', {
                                        done: String(group.steps.filter((step) => step.done).length),
                                        total: String(group.steps.length),
                                    })}
                                </span>
                            }
                            actions={group.steps.every((step) => step.done) ? <span className="shrink-0 text-[12px]/4 font-medium text-status-live">{trans('Done')}</span> : undefined}
                        >
                            {group.steps.map((step) => (
                                <SetupStep
                                    key={step.key}
                                    number={numbers.get(step.key) ?? 0}
                                    state={state(step, group.locked)}
                                    title={step.title}
                                    body={step.body}
                                    href={step.key === 'machine' && !canManage ? machinesHref : step.href}
                                    result={results[step.key] ?? null}
                                    locked={group.locked}
                                    meta={step.key === 'plan' ? trialMeta : null}
                                    nextLabel={label(step.key, 'next')}
                                    todoLabel={label(step.key, 'todo')}
                                    dialog={step.key === 'machine' && canManage}
                                    onAct={connect}
                                    extra={
                                        step.key === 'backups' ? (
                                            <div className="flex flex-wrap items-center gap-1.5 pt-2.5">
                                                {destinations.map((destination) => (
                                                    <Link
                                                        key={destination.key}
                                                        href={destinationsHref}
                                                        className="flex items-center gap-1.5 rounded-[6px] border-[0.5px] border-edge-strong bg-surface-badge py-1 pr-2 pl-[7px] text-[12px]/4 font-medium text-fg-secondary transition-colors hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                    >
                                                        {destination.logo ? (
                                                            <BrandLogo name={destination.logo} size={12} />
                                                        ) : (
                                                            <FilledIcon name="machines-fill" size={12} className="text-fg-muted" />
                                                        )}
                                                        {destination.label}
                                                    </Link>
                                                ))}
                                            </div>
                                        ) : undefined
                                    }
                                    art={
                                        step.key === 'backups' || step.key === 'machine' ? (
                                            <EmptyArt kind="upload" className="h-[130px]! w-[300px]!" />
                                        ) : step.key === 'service' ? (
                                            <EmptyArt kind="project-graph-blue" className="h-[120px]! w-[300px]!" />
                                        ) : undefined
                                    }
                                />
                            ))}
                        </DashTray>
                    ))}
                </div>

                <aside
                    className="grid min-w-0 content-start gap-[26px] border-edge-tabs px-5 py-7 max-xl:border-t-[0.5px] md:max-xl:grid-cols-2 xl:border-l-[0.5px]"
                    aria-label={trans('Help with setup')}
                >
                    <RailSection title={trans('Get connected')}>
                        <RailRow
                            title={trans('Install daemon')}
                            description={trans('One-line install')}
                            icon="terminal-fill"
                            href={canManage ? undefined : machinesHref}
                            dialog={canManage}
                            onClick={() => {
                                if (canManage) connect();
                            }}
                        />
                        <RailRow title={trans('SSH')} description={trans('Connect with a key')} icon="key-fill" onClick={() => soon(trans('Connecting over SSH'))} />
                        <RailRow
                            title={trans('Import')}
                            description={trans('Bring existing machines')}
                            icon="upload-fill"
                            href={canManage ? undefined : machinesHref}
                            dialog={canManage}
                            onClick={() => {
                                if (canManage) connect();
                            }}
                        />
                        <RailRow
                            title={trans('Cloud providers')}
                            description={trans('Hetzner, DigitalOcean…')}
                            logo="hetzner"
                            onClick={() => soon(trans('Connecting a cloud provider account'))}
                        />
                        <RailRow title={trans('API keys')} description={trans('Automate ServerOS')} icon="code-fill" href={onWorkspace(settingsRoutes.api(workspace.slug)).url} />
                        <RailRow title={trans('MCP')} description={trans('Connect your agent')} logo="claude" dialog onClick={() => setMcpOpen(true)} />
                    </RailSection>

                    <RailSection title={trans('Need a hand?')}>
                        <RailRow
                            title={trans('Ask AI')}
                            description={trans('About anything in :name', { name: workspace.name })}
                            icon="sparkle-fill"
                            kbd="⌘J"
                            aria-controls="assistant-panel"
                            aria-expanded={assistant.open}
                            onClick={() => assistant.toggle()}
                        />
                        {discordUrl ? <RailRow title={trans('Discord')} description={workspaceAddress(discordUrl)} logo="discord" href={discordUrl} external /> : null}
                    </RailSection>
                </aside>
            </div>

            {canManage ? <MachineConnector ref={connector} /> : null}
            <McpDialog open={mcpOpen} onOpenChange={setMcpOpen} />
        </>
    );
}
