/** resources/js/components/updates/RolloutsTable.vue */
import { CircleCheck, CircleDashed, CirclePause, CircleX, LoaderCircle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import TintBadge from '@/ui/components/summary/TintBadge';
import type { TintTone } from '@/ui/components/summary/TintBadge';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import type { Tone } from '@/ui/lib/jobStatus';
import { rolloutStatus, shortAgo } from './updates';
import type { Rollout } from './updates';

const tones: Record<Tone, TintTone> = {
    green: 'green',
    red: 'red',
    amber: 'amber',
    blue: 'blue',
    neutral: 'grey',
};

const icons: Record<Rollout['state'], LucideIcon> = {
    pending: CircleDashed,
    running: LoaderCircle,
    paused: CirclePause,
    done: CircleCheck,
    failed: CircleX,
    cancelled: CircleDashed,
};

export default function RolloutsTable({ rollouts, onOpen, className }: { rollouts: Rollout[]; onOpen?: (id: number) => void; className?: string }) {
    const mounted = useMounted();

    return (
        <DashTable
            className={className}
            head={
                <>
                    <DashTh icon="update-fill" width={300} first>
                        {trans('Rollout')}
                    </DashTh>
                    <DashTh icon="table-fill" width={140}>
                        {trans('Versions')}
                    </DashTh>
                    <DashTh icon="activity-fill" width={150}>
                        {trans('Status')}
                    </DashTh>
                    <DashTh icon="machines-fill" width={200}>
                        {trans('Machines')}
                    </DashTh>
                    <DashTh icon="user-fill" width={160}>
                        {trans('By')}
                    </DashTh>
                    <DashTh icon="history" fill className="border-r-0!">
                        {trans('Started')}
                    </DashTh>
                </>
            }
        >
            {rollouts.map((rollout) => (
                <DashTr key={rollout.id} clickable onClick={() => onOpen?.(rollout.id)}>
                    <DashTd first>
                        <span className="truncate font-medium tracking-[-0.01em] text-fg-primary">{rollout.name}</span>
                    </DashTd>
                    <DashTd>
                        <span className="text-fg-tertiary">{rollout.mode === 'exact' ? trans('Exact versions') : trans('Latest')}</span>
                    </DashTd>
                    <DashTd>
                        <TintBadge
                            tone={tones[rolloutStatus(rollout).tone]}
                            icon={icons[rollout.state]}
                            spin={rollout.state === 'running'}
                            label={rolloutStatus(rollout).label}
                        />
                    </DashTd>
                    <DashTd>
                        <span className="tabular-nums">{trans(':finished of :total done', { finished: String(rollout.finished), total: String(rollout.total) })}</span>
                        {rollout.failed ? <span className="text-status-down">{trans(':count failed', { count: String(rollout.failed) })}</span> : null}
                    </DashTd>
                    <DashTd>
                        <span className="truncate text-fg-tertiary">{rollout.by ?? '–'}</span>
                    </DashTd>
                    <DashTd className="border-r-0!">
                        {/* Times read the clock and the time zone: only in the browser. */}
                        <span className="text-fg-muted" title={mounted && rollout.createdAt ? new Date(rollout.createdAt).toLocaleString() : undefined}>
                            {!mounted
                                ? ''
                                : rollout.state === 'pending' && rollout.scheduledFor
                                  ? trans('Starts :when', { when: new Date(rollout.scheduledFor).toLocaleString() })
                                  : shortAgo(rollout.startedAt ?? rollout.createdAt)}
                        </span>
                    </DashTd>
                </DashTr>
            ))}
        </DashTable>
    );
}
