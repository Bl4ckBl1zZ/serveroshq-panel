/** resources/js/components/machines/OtherProcessesTable.vue */
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import CpuBar from '@/ui/components/machines/CpuBar';
import { bytes } from '@/ui/components/machines/serviceFormat';
import { trans } from '@/ui/lib/i18n';

export type OtherProcesses = {
    cpu: number;
    memUsed: number;
    processes: number;
    at: number;
    top: {
        name: string;
        user: string;
        kernel: boolean;
        cpu: number;
        memUsed: number;
        processes: number;
    }[];
};

export default function OtherProcessesTable({ other }: { other: OtherProcesses }) {
    return (
        <section className="flex flex-col gap-3" aria-label={trans('Other processes')}>
            <div className="flex flex-wrap items-baseline gap-2">
                <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Other processes')}</h2>
                <span className="text-[12px]/4 text-fg-muted">{trans('Not services: started from a login session, cron or the kernel')}</span>
                <span className="grow" />
                <span className="text-[12px]/4 text-fg-muted tabular-nums">
                    {trans(':cpu% CPU and :memory in total', {
                        cpu: String(Math.round(other.cpu)),
                        memory: bytes(other.memUsed),
                    })}
                </span>
            </div>
            <div className="dash-card overflow-hidden">
                <DashTable
                    head={
                        <>
                            <DashTh icon="terminal-fill" width={320} first>
                                {trans('Process')}
                            </DashTh>
                            <DashTh icon="user-fill" width={140}>
                                {trans('User')}
                            </DashTh>
                            <DashTh icon="activity-fill" width={260}>
                                {trans('CPU')}
                            </DashTh>
                            <DashTh width={140}>{trans('Memory')}</DashTh>
                            <DashTh fill className="border-r-0!">
                                {trans('Processes')}
                            </DashTh>
                        </>
                    }
                >
                    {other.top.map((group) => (
                        <DashTr key={`${group.user}-${group.name}-${group.kernel}`}>
                            <DashTd first>
                                {group.kernel ? (
                                    <span className="font-medium text-fg-primary">{trans('Kernel')}</span>
                                ) : (
                                    <span className="max-w-[280px] truncate font-ui-mono text-[12px]/4 text-fg-primary" title={group.name}>
                                        {group.name}
                                    </span>
                                )}
                            </DashTd>
                            <DashTd>{group.user || '–'}</DashTd>
                            <DashTd>
                                <CpuBar cpu={Math.round(group.cpu)} themed className="min-w-0 grow" />
                            </DashTd>
                            <DashTd>
                                <span className="tabular-nums">{bytes(group.memUsed)}</span>
                            </DashTd>
                            <DashTd className="border-r-0!">
                                <span className="tabular-nums">{group.processes}</span>
                            </DashTd>
                        </DashTr>
                    ))}
                </DashTable>
            </div>
        </section>
    );
}
