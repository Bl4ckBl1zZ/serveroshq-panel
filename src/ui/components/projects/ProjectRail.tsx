/** resources/js/components/projects/ProjectRail.vue */
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import type { Member } from './types';

const memberDot: Record<Member['state'], string> = {
    up: 'bg-status-live shadow-[0_0_4px_color-mix(in_srgb,var(--dash-live)_50%,transparent)]',
    pending: 'bg-status-deploying animate-pulse',
    failed: 'bg-status-down',
    offline: 'bg-status-stopped',
};
const memberLabel: Record<Member['state'], string> = {
    up: 'On the network',
    pending: 'Joining',
    failed: 'Couldn’t join',
    offline: 'Offline',
};

const card = 'flex w-full flex-col overflow-hidden rounded-[10px] border-[0.5px] border-edge-card bg-surface-main shadow-card';
const head = 'flex h-10 shrink-0 items-center gap-2 border-b-[0.5px] border-edge-cell pr-3 pl-3.5';

export default function ProjectRail({
    cidr,
    members,
    previews,
    production,
    canManage = false,
    busy = false,
    onToggle,
    onConfigure,
    className,
}: {
    cidr: string;
    members: Member[];
    previews: {
        enabled: boolean;
        repo: string;
        copyData: boolean;
        limit: number;
        open: number;
    };
    production: string;
    canManage?: boolean;
    busy?: boolean;
    onToggle?: (on: boolean) => void;
    onConfigure?: () => void;
    className?: string;
}) {
    const blurb = !previews.repo
        ? trans('Each pull request can get its own copy of :env, running its code, on a machine you pick.', { env: production })
        : previews.copyData
          ? trans('Each pull request on :repo gets its own preview, with a copy of :env’s data.', { repo: previews.repo, env: production })
          : trans('Each pull request on :repo gets its own preview of :env, with data of its own.', { repo: previews.repo, env: production });

    return (
        <aside className={cn('flex w-full flex-col gap-3', className)}>
            <section className={card}>
                <header className={head}>
                    <h2 className="min-w-0 grow truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Private network')}</h2>
                    <span className="font-ui-mono text-[11.5px]/4 whitespace-nowrap text-fg-tertiary">{cidr}</span>
                </header>
                {!members.length ? <p className="px-3.5 py-3 text-[12.5px]/[18px] text-fg-tertiary">{trans('Machines join it when something on them is added to the project.')}</p> : null}
                {members.map((member) => (
                    <div key={member.machine} className="flex h-[38px] items-center gap-2 px-3.5" title={member.error ?? trans(memberLabel[member.state])}>
                        <BrandLogo name={member.provider} />
                        <span className="min-w-0 grow truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-secondary">{member.name}</span>
                        <span className="font-ui-mono text-[11.5px]/4 whitespace-nowrap text-fg-tertiary">{member.address}</span>
                        <span className={cn('size-1.5 shrink-0 rounded-full', memberDot[member.state])} />
                    </div>
                ))}
            </section>

            <section className={card}>
                <header className={head}>
                    <h2 className="min-w-0 grow truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Pull request previews')}</h2>
                    <DashSwitch value={previews.enabled} onValueChange={(value) => onToggle?.(value)} size="sm" label={trans('Pull request previews')} disabled={!canManage || busy} />
                </header>
                <div className="flex flex-col gap-2.5 px-3.5 pt-3 pb-3.5">
                    <p className="text-[12.5px]/[18px] tracking-[-0.005em] text-pretty text-fg-tertiary">{blurb}</p>
                    <button
                        type="button"
                        className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-[8px] border-[0.5px] border-[#dedede] bg-white px-2.5 text-left transition-colors hover:border-edge-tile disabled:cursor-default disabled:hover:border-[#dedede] dark:border-[#2c2c2c] dark:bg-[#1e1e1e] dark:disabled:hover:border-[#2c2c2c]"
                        disabled={!canManage}
                        onClick={() => onConfigure?.()}
                    >
                        <BrandLogo name="github" />
                        <span className={cn('min-w-0 grow truncate text-[13px]/5 font-medium tracking-[-0.01em]', previews.repo ? 'text-fg-secondary' : 'text-fg-muted')}>{previews.repo || trans('Choose a repository')}</span>
                        {previews.repo ? (
                            <span className="text-[12px]/4 tracking-[-0.005em] whitespace-nowrap text-fg-tertiary">
                                {trans(':open of :limit open', {
                                    open: String(previews.open),
                                    limit: String(previews.limit),
                                })}
                            </span>
                        ) : null}
                    </button>
                </div>
            </section>
        </aside>
    );
}
