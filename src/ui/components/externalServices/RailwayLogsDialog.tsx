/**
 * A deployment's build or deploy log, read from Railway through the panel each time it opens or
 * is refreshed (GET workspace.external-services.railway.logs): its last lines, oldest first.
 */
import { useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import { railwayLogKindFor, railwayLogsError, railwayLogTone } from '@/ui/components/externalServices/railway';
import type { RailwayDeploymentRow, RailwayLogKind, RailwayLogLine, RailwayLogs, RailwayLogTone } from '@/ui/components/externalServices/railway';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import railwayRoutes from '@/ui/routes/workspace/external-services/railway';

type Props = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    workspaceSlug: string;
    serviceId: number;
    serviceName: string;
    deployment: RailwayDeploymentRow | null;
};

const tones: Record<RailwayLogTone, { row: string; text: string }> = {
    error: { row: 'bg-status-down/8', text: 'text-status-down' },
    warn: { row: 'bg-[#f5a833]/5', text: 'text-[#c77d12] dark:text-[#f5a833]' },
    info: { row: '', text: 'text-fg-secondary' },
    debug: { row: '', text: 'text-fg-tertiary' },
};

function clock(iso: string): string {
    const at = new Date(iso);

    return Number.isNaN(at.getTime()) ? '' : at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function stamp(iso: string): string | undefined {
    const at = new Date(iso);

    return Number.isNaN(at.getTime()) ? undefined : at.toLocaleString();
}

export default function RailwayLogsDialog({ open, onOpenChange, workspaceSlug, serviceId, serviceName, deployment }: Props) {
    const [kind, setKind] = useState<RailwayLogKind>('deploy');
    const [lines, setLines] = useState<RailwayLogLine[] | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Answers to an older read (another log, a closed dialog) are dropped.
    const ticket = useRef(0);
    const scroller = useRef<HTMLDivElement>(null);

    async function load(which: RailwayLogKind): Promise<void> {
        if (deployment === null) return;
        const mine = ++ticket.current;
        setKind(which);
        setLoading(true);
        setError(null);
        const url = onWorkspace(railwayRoutes.logs({ workspace: workspaceSlug, externalService: serviceId, deployment: deployment.id }, { query: { kind: which } })).url;

        try {
            const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
            const body: unknown = await response.json().catch(() => null);
            if (mine !== ticket.current) return;
            if (!response.ok) {
                setLines(null);
                setError(railwayLogsError(response.status, body));

                return;
            }
            setLines((body as RailwayLogs | null)?.lines ?? []);
        } catch (cause) {
            if (mine !== ticket.current) return;
            setLines(null);
            setError(errorMessage(cause));
        } finally {
            if (mine === ticket.current) setLoading(false);
        }
    }

    useWatch(open, (shown) => {
        if (!shown) {
            ticket.current++;
            setLoading(false);

            return;
        }
        setLines(null);
        if (deployment !== null) void load(railwayLogKindFor(deployment));
    });

    // Newest lines last, so the view starts at the bottom.
    useEffect(() => {
        if (lines !== null && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    }, [lines]);

    function pick(which: RailwayLogKind): void {
        if (which === kind && lines !== null) return;
        setLines(null);
        void load(which);
    }

    const commit = deployment?.commit ?? null;
    const kinds: { key: RailwayLogKind; label: string }[] = [
        { key: 'build', label: trans('Build') },
        { key: 'deploy', label: trans('Deploy') },
    ];

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="workspace-panel ds-modal flex max-h-[calc(100svh-2rem)] flex-col gap-0 overflow-hidden !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[820px]"
                showCloseButton={false}
            >
                <div className="flex items-start gap-3 pt-[18px] pr-4 pb-3 pl-5">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Logs of :name', { name: serviceName })}</DialogTitle>
                        <DialogDescription className="truncate text-[13px]/5 text-fg-tertiary">
                            {deployment === null
                                ? ''
                                : [commit ? commit.hash.slice(0, 7) : deployment.id.slice(0, 8), commit?.message ?? null, timeAgo(deployment.createdAt)].filter(Boolean).join(' · ')}
                        </DialogDescription>
                    </div>
                    <kbd className="flex h-5 items-center rounded-[5px] border-[0.5px] border-edge-strong px-1.5 font-ui text-[11px]/[14px] text-fg-muted">Esc</kbd>
                </div>

                <div className="flex items-center gap-2 px-5 pb-3">
                    <div className="flex gap-0.5 rounded-[7px] border-[0.5px] border-edge-row bg-surface-well p-0.5" role="group" aria-label={trans('Logs')}>
                        {kinds.map((option) => (
                            <button
                                key={option.key}
                                type="button"
                                className={cn(
                                    'flex h-[22px] cursor-pointer items-center rounded-[5px] px-[9px] text-[12px]/4 font-medium tracking-[-0.01em] focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                    kind === option.key ? 'border-[0.5px] border-edge-control bg-surface-pill text-fg-primary' : 'text-fg-muted hover:text-fg-secondary',
                                )}
                                aria-pressed={kind === option.key}
                                onClick={() => pick(option.key)}
                            >
                                {option.label}
                            </button>
                        ))}
                    </div>
                    <span className="grow" />
                    <DashButton size="sm" icon="history" label={trans('Refresh')} loading={loading} disabled={deployment === null} onClick={() => void load(kind)} />
                </div>

                <div
                    ref={scroller}
                    className="mx-5 min-h-60 flex-1 overflow-auto rounded-[10px] border-[0.5px] border-edge-tray bg-surface-tray py-2 font-ui-mono text-[12px]/[18px]"
                    aria-busy={loading || undefined}
                    tabIndex={0}
                >
                    {error ? (
                        <p className="px-3 font-ui text-[12.5px]/[18px] text-status-down" role="alert">
                            {error}
                        </p>
                    ) : lines === null ? (
                        <p className="px-3 text-fg-faint">{trans('Loading…')}</p>
                    ) : lines.length === 0 ? (
                        <p className="px-3 text-fg-faint">{trans('No log output.')}</p>
                    ) : (
                        lines.map((line, index) => {
                            const tone = tones[railwayLogTone(line.severity)];

                            return (
                                <div key={index} className={cn('flex items-start gap-3 px-3 py-px', tone.row)}>
                                    <time className="shrink-0 whitespace-nowrap text-fg-faint" dateTime={line.timestamp || undefined} title={stamp(line.timestamp)}>
                                        {clock(line.timestamp)}
                                    </time>
                                    <span className={cn('min-w-0 flex-1 break-words whitespace-pre-wrap', tone.text)}>{line.message}</span>
                                </div>
                            );
                        })
                    )}
                </div>

                <div className="flex items-center gap-2 px-5 pt-3 pb-4">
                    <p className="min-w-0 grow text-[12px]/4 text-fg-muted">{trans('Up to the last 300 lines, newest at the bottom.')}</p>
                    <DashButton label={trans('Close')} onClick={() => onOpenChange(false)} />
                </div>
            </DialogContent>
        </Dialog>
    );
}