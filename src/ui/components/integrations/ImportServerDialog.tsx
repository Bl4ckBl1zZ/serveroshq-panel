/** resources/js/components/integrations/ImportServerDialog.vue */
import { useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import type { CloudServer } from '@/ui/components/integrations/integrations';
import { sendJson } from '@/ui/components/integrations/integrations';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import { status as connectStatus } from '@/ui/routes/workspace/machines/connect';
import type { Workspace } from '@/ui/types';

type Props = {
    server: CloudServer | null;
    providerName: string;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

export default function ImportServerDialog({ server, providerName, open = false, onOpenChange }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const slug = page.props.workspace.slug;

    const [command, setCommand] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const enrolment = useRef<number | null>(null);
    const [joined, setJoined] = useState(false);
    const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
    const makeSeq = useRef(0);

    function stop(): void {
        clearInterval(timer.current);
        timer.current = undefined;
    }

    async function make(): Promise<void> {
        const seq = ++makeSeq.current;
        setLoading(true);
        setError('');
        setCommand('');
        setJoined(false);
        stop();
        const result = await sendJson<{ command: string; enrolmentId: number }>('POST', onWorkspace(machinesRoutes.connect(slug)).url, {});
        // A newer make(), a close or an unmount superseded this request.
        if (seq !== makeSeq.current) return;
        setLoading(false);
        if (!result.ok) {
            setError(result.message || trans('Could not create an install command.'));

            return;
        }
        setCommand(result.data.command);
        enrolment.current = result.data.enrolmentId;
        stop();
        timer.current = setInterval(() => void poll(), 4000);
    }

    async function poll(): Promise<void> {
        if (enrolment.current === null) return;
        const result = await sendJson<{ state: string; machineName: string | null }>('GET', onWorkspace(connectStatus({ workspace: slug, enrolment: enrolment.current })).url);
        if (!result.ok) return;
        if (result.data.state === 'expired') {
            stop();
            setError(trans('The command expired. Make a new one.'));
        }
        if (['enrolled', 'connected', 'discovered'].includes(result.data.state)) {
            stop();
            setJoined(true);
            toast.success(trans(':name joined and is linked to its server.', { name: result.data.machineName ?? server?.name ?? '' }));
            router.reload({ only: ['servers', 'usage', 'dependents'] });
        }
    }

    async function copy(): Promise<void> {
        try {
            await navigator.clipboard.writeText(command);
            toast.success(trans('Install command copied'));
        } catch {
            toast.error(trans('Could not copy. Select the command and copy it manually.'));
        }
    }

    useWatch(open, (shown) => {
        if (shown) {
            void make();
        } else {
            makeSeq.current++;
            setLoading(false);
            stop();
        }
    });

    useEffect(
        () => () => {
            makeSeq.current++;
            stop();
        },
        [],
    );

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[560px]" showCloseButton={false}>
                {server ? (
                    <div className="flex flex-col">
                        <div className="flex items-start gap-3 pt-[18px] pr-4 pb-4 pl-5">
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Import :name', { name: server.name })}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                                    {trans('Run this on :name as root. It installs the ServerOS daemon, and the server joins :workspace linked to its :provider server.', {
                                        name: server.ipv4 ? `${server.name} (${server.ipv4})` : server.name,
                                        workspace: page.props.workspace.name,
                                        provider: providerName,
                                    })}
                                </DialogDescription>
                            </div>
                            <kbd className="flex h-5 items-center rounded-[5px] border-[0.5px] border-edge-strong px-1.5 font-ui text-[11px]/[14px] text-fg-muted">Esc</kbd>
                        </div>
                        <div className="flex flex-col gap-3 px-5 pb-[18px]">
                            {command ? (
                                <pre className="max-h-40 overflow-auto rounded-[8px] border-[0.5px] border-edge-field bg-surface-field px-3 py-2.5 font-ui-mono text-[12px]/[18px] break-all whitespace-pre-wrap text-fg-secondary shadow-field">
                                    {command}
                                </pre>
                            ) : loading ? (
                                <p className="text-[13px]/5 text-fg-muted" role="status">
                                    {trans('Making a join command…')}
                                </p>
                            ) : null}
                            {error ? (
                                <p className="text-[12.5px]/[18px] text-status-down" role="alert">
                                    {error}
                                </p>
                            ) : command && !joined ? (
                                <p className="flex items-center gap-2 text-[12.5px]/4 text-fg-muted" role="status">
                                    <span className="size-1.5 animate-pulse rounded-full bg-status-deploying motion-reduce:animate-none" />
                                    {trans('Waiting for :name to say hello…', { name: server.name })}
                                </p>
                            ) : null}
                        </div>
                        <div className="flex items-center justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                            {error ? <DashButton label={trans('New command')} onClick={() => void make()} /> : null}
                            <DashButton label={trans('Close')} onClick={() => onOpenChange?.(false)} />
                            <DashButton variant="primary" icon="copy" label={trans('Copy command')} disabled={!command} onClick={() => void copy()} />
                        </div>
                    </div>
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
