/** resources/js/components/workflows/AgentRunPanel.vue: who asked for an agent's run, why, and approving or declining it. */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import type { AgentRun, Run, UndoOption } from '@/ui/components/workflows/kinds';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { workspacePath } from '@/ui/lib/workspaceRoute';

type Props = {
    run: Run & { agent: AgentRun };
    workflowId: number;
    canManage: boolean;
    twoFactor: boolean;
};

export default function AgentRunPanel({ run, workflowId, canManage, twoFactor }: Props) {
    const [declining, setDeclining] = useState(false);
    const [why, setWhy] = useState('');
    const [busy, setBusy] = useState(false);
    const [confirming, setConfirming] = useState<string | null>(null);

    const kindLabel: Record<AgentRun['kind'], string> = {
        mcp: trans('MCP client'),
        api: trans('API key'),
        assistant: trans('Ask AI'),
        fixes: trans('Fixes agent'),
        task: trans('Coding agent'),
    };

    const approval = run.agent.approval;
    const pending = run.state === 'approval' && approval?.state === 'pending';

    const expires = run.agent.expiresAt ? new Date(run.agent.expiresAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;

    const decided = (() => {
        if (!approval || approval.state === 'pending') return null;
        if (approval.state === 'approved') return trans('Approved by :name', { name: approval.by ?? '' });
        if (approval.state === 'expired') return trans('Nobody approved it in time, so it didn’t run.');

        return approval.why ? trans('Declined by :name: :why', { name: approval.by ?? '', why: approval.why }) : trans('Declined by :name', { name: approval.by ?? '' });
    })();

    function undoKey(option: UndoOption): string {
        return `${option.node}:${option.kind}`;
    }

    function undoLabel(option: UndoOption): string {
        switch (option.kind) {
            case 'start':
                return trans('Start it again');
            case 'stop':
                return trans('Stop it again');
            case 'restore':
                return trans('Restore the snapshot');
            default:
                return trans('Go back to :commit', { commit: option.commit ?? '' });
        }
    }

    function undo(option: UndoOption): void {
        if (option.kind === 'restore' && confirming !== undoKey(option)) {
            setConfirming(undoKey(option));

            return;
        }
        setBusy(true);
        router.post(
            workspacePath(`/workflows/${workflowId}/runs/${run.id}/undo/${option.node}`),
            { kind: option.kind, confirm: option.kind === 'restore' },
            {
                preserveScroll: true,
                onError: (errors: Record<string, string>) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t undo it.')),
                onFinish: () => {
                    setBusy(false);
                    setConfirming(null);
                },
            },
        );
    }

    function post(action: 'approve' | 'decline'): void {
        setBusy(true);
        router.post(workspacePath(`/workflows/${workflowId}/runs/${run.id}/${action}`), action === 'decline' ? { why: why.trim() || null } : {}, {
            preserveScroll: true,
            onSuccess: () => {
                setDeclining(false);
                toast.success(action === 'approve' ? trans('Approved. It’s running now.') : trans('Declined. Nothing ran.'));
            },
            onError: (errors: Record<string, string>) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t do that.')),
            onFinish: () => setBusy(false),
        });
    }

    return (
        <section className="flex flex-col gap-2.5 text-[13px]/5" aria-label={trans('Agent run')}>
            <div className="flex flex-col gap-0.5">
                <span className="font-medium text-fg-primary">{pending ? trans(':agent asked to run this', { agent: run.agent.name }) : trans('Started by :agent', { agent: run.agent.name })}</span>
                <span className="text-[12px]/4 text-fg-tertiary">{kindLabel[run.agent.kind] ?? run.agent.kind}</span>
            </div>
            {run.agent.reason ? <p className="rounded-[8px] bg-surface-tile px-2.5 py-2 text-fg-secondary">“{run.agent.reason}”</p> : null}

            {pending ? (
                <>
                    <div className="flex flex-col gap-1">
                        <span className="text-[12px]/4 text-fg-tertiary">{trans('It will run these steps:')}</span>
                        <ol className="flex flex-col gap-0.5">
                            {run.agent.steps.map((step, i) => (
                                <li key={step.id} className="flex items-baseline gap-2">
                                    <span className="text-[12px]/4 text-fg-faint tabular-nums">{i + 1}.</span>
                                    <span className="text-fg-primary">{trans(step.title)}</span>
                                    {step.destructive ? <span className="text-[12px]/4 text-status-pending">{trans('stops or replaces things')}</span> : null}
                                </li>
                            ))}
                        </ol>
                    </div>
                    {expires ? <span className="text-[12px]/4 text-fg-faint">{trans('Waits until :when, then expires.', { when: expires })}</span> : null}
                    {canManage ? (
                        <>
                            {declining ? (
                                <div className="flex flex-col gap-2">
                                    <label className="dash-field">
                                        <span className="sr-only">{trans('Why (optional)')}</span>
                                        <input
                                            value={why}
                                            maxLength={500}
                                            placeholder={trans('Why (optional)')}
                                            className="h-full w-full bg-transparent px-2.5 text-[13px]/5 text-fg-primary outline-none"
                                            onChange={(e) => setWhy(e.target.value)}
                                        />
                                    </label>
                                    <div className="flex gap-2">
                                        <DashButton size="sm" label={trans('Back')} onClick={() => setDeclining(false)} />
                                        <DashButton size="sm" variant="danger" loading={busy} label={trans('Decline')} onClick={() => post('decline')} />
                                    </div>
                                </div>
                            ) : (
                                <div className="flex flex-wrap gap-2">
                                    <DashButton size="sm" variant="primary" loading={busy} disabled={!twoFactor} label={trans('Approve and run')} onClick={() => post('approve')} />
                                    <DashButton size="sm" label={trans('Decline')} onClick={() => setDeclining(true)} />
                                </div>
                            )}
                            {!twoFactor ? <span className="text-[12px]/4 text-fg-tertiary">{trans('Turn on two-factor authentication to approve an agent’s run.')}</span> : null}
                        </>
                    ) : null}
                </>
            ) : decided ? (
                <span className="text-[12px]/4 text-fg-tertiary">{decided}</span>
            ) : null}

            {canManage && run.undo?.length ? (
                <div className="flex flex-col gap-1.5 border-t-[0.5px] border-edge pt-2.5">
                    <span className="text-[12px]/4 text-fg-tertiary">{trans('Undo what it did')}</span>
                    {run.undo.map((option) => (
                        <div key={undoKey(option)} className="flex flex-col gap-1.5">
                            <div className="flex items-center gap-2">
                                <span className="min-w-0 flex-1 truncate text-fg-secondary">{trans(option.title)}</span>
                                <DashButton
                                    size="sm"
                                    variant={confirming === undoKey(option) ? 'danger' : 'secondary'}
                                    disabled={busy || !twoFactor}
                                    label={confirming === undoKey(option) ? trans('Restore') : undoLabel(option)}
                                    onClick={() => undo(option)}
                                />
                            </div>
                            {confirming === undoKey(option) ? (
                                <span className="text-[12px]/4 text-status-pending">{trans('This puts back the data as it was just before this step. Anything written since is lost.')}</span>
                            ) : null}
                        </div>
                    ))}
                    {!twoFactor ? <span className="text-[12px]/4 text-fg-tertiary">{trans('Turn on two-factor authentication to undo an agent’s steps.')}</span> : null}
                </div>
            ) : null}
        </section>
    );
}
