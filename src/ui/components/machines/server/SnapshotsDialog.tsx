/** resources/js/components/machines/server/SnapshotsDialog.vue */
import { useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import type { MachineCloudServer, Snapshot } from '@/ui/components/integrations/integrations';
import { sendJson } from '@/ui/components/integrations/integrations';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import serverRoutes from '@/ui/routes/workspace/machines/server';
import snapshotRoutes from '@/ui/routes/workspace/machines/server/snapshots';
import type { Workspace } from '@/ui/types';

type Props = {
    machine: { id: number; name: string };
    cloud: MachineCloudServer;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

const fieldClass =
    'h-8 min-w-0 flex-1 rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';

function when(iso: string | null): string {
    return iso
        ? new Date(iso).toLocaleString([], {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
          })
        : '–';
}

export default function SnapshotsDialog({ machine, cloud, open = false, onOpenChange }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const args = {
        workspace: page.props.workspace.slug,
        machine: machine.id,
    };

    const [snapshots, setSnapshots] = useState<Snapshot[] | null>(null);
    const [loadError, setLoadError] = useState('');
    const [name, setName] = useState('');
    const [taking, setTaking] = useState(false);
    const [error, setError] = useState('');
    const [confirming, setConfirming] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<string | null>(null);

    function defaultName(): string {
        return `${machine.name} ${new Date().toISOString().slice(0, 10)}`;
    }

    const asked = useRef(0);

    async function load(): Promise<void> {
        const ticket = ++asked.current;
        setLoadError('');
        const result = await sendJson<{ snapshots: Snapshot[] }>('GET', onWorkspace(serverRoutes.snapshots(args)).url);
        if (ticket !== asked.current) return;
        if (!result.ok) {
            setLoadError(result.message || trans('Snapshots couldn’t be loaded. Try again.'));

            return;
        }
        setSnapshots(result.data.snapshots);
    }

    useWatch(open, (shown) => {
        if (!shown) {
            asked.current++;

            return;
        }
        setSnapshots(null);
        setError('');
        setConfirming(null);
        setName(defaultName());
        void load();
    });

    async function take(): Promise<void> {
        if (!name.trim()) return;
        setTaking(true);
        setError('');
        const result = await sendJson<{ snapshot: Snapshot }>('POST', onWorkspace(snapshotRoutes.store(args)).url, { name: name.trim() });
        setTaking(false);
        if (!result.ok) {
            setError(result.message || trans('That didn’t work. Try again.'));

            return;
        }
        setSnapshots((list) => [result.data.snapshot, ...(list ?? [])]);
        setName(defaultName());
        toast.success(
            trans('Taking a snapshot of :name. It’s ready in a few minutes.', {
                name: machine.name,
            }),
        );
    }

    async function remove(snapshot: Snapshot): Promise<void> {
        if (confirming !== snapshot.id) {
            setConfirming(snapshot.id);

            return;
        }
        setDeleting(snapshot.id);
        const result = await sendJson<{ deleted: string }>(
            'DELETE',
            onWorkspace(
                snapshotRoutes.destroy({
                    ...args,
                    snapshot: snapshot.id,
                }),
            ).url,
        );
        setDeleting(null);
        setConfirming(null);
        if (!result.ok) {
            setError(result.message || trans('That didn’t work. Try again.'));

            return;
        }
        setSnapshots((list) => (list ?? []).filter((s) => s.id !== snapshot.id));
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="workspace-panel ds-modal flex max-h-[calc(100svh-2rem)] flex-col gap-0 overflow-hidden !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[520px]"
                showCloseButton={false}
            >
                <div className="flex items-start gap-3 pt-[18px] pr-4 pb-4 pl-5">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Snapshots of :name', { name: machine.name })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {trans('A copy of its whole disk, kept at :provider. You can make a new server from one there. :provider charges for the space.', {
                                provider: cloud.integration.name,
                            })}
                            {!cloud.rules.snapshotsPerServer
                                ? ' ' +
                                  trans(':provider keeps snapshots for the whole account, so this lists all of them.', {
                                      provider: cloud.integration.name,
                                  })
                                : null}
                        </DialogDescription>
                    </div>
                    <kbd className="flex h-5 items-center rounded-[5px] border-[0.5px] border-edge-strong px-1.5 font-ui text-[11px]/[14px] text-fg-muted">Esc</kbd>
                </div>

                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pb-[18px]">
                    <form
                        className="flex items-center gap-2"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void take();
                        }}
                    >
                        <input value={name} onChange={(e) => setName(e.target.value)} type="text" maxLength={100} required aria-label={trans('Snapshot name')} className={fieldClass} />
                        <DashButton type="submit" variant="primary" label={trans('Take snapshot')} loading={taking} />
                    </form>
                    {error ? (
                        <p className="text-[12.5px]/[18px] text-status-down" role="alert">
                            {error}
                        </p>
                    ) : null}

                    <div className="flex flex-col rounded-[10px] border-[0.5px] border-edge-card bg-surface-card">
                        {loadError ? (
                            <p className="px-3.5 py-3 text-[13px]/5 text-status-down" role="alert">
                                {loadError}
                            </p>
                        ) : snapshots === null ? (
                            <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted" role="status">
                                {trans('Loading snapshots…')}
                            </p>
                        ) : snapshots.length === 0 ? (
                            <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{trans('No snapshots yet.')}</p>
                        ) : null}
                        {(snapshots ?? []).map((snapshot) => (
                            <div key={snapshot.id} className="flex items-center gap-3 border-t-[0.5px] border-edge px-3 py-2 first:border-t-0">
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate text-[13px]/5 font-medium text-fg-primary">{snapshot.name || trans('Snapshot')}</span>
                                    <span className="text-[12px]/4 text-fg-muted">
                                        {when(snapshot.createdAt)}
                                        {snapshot.status === 'creating' ? (
                                            <> · {trans('Being taken')}</>
                                        ) : snapshot.sizeGb !== null ? (
                                            <>
                                                {' · '}
                                                {trans(':size GB', {
                                                    size: snapshot.sizeGb.toFixed(1),
                                                })}
                                            </>
                                        ) : null}
                                    </span>
                                </span>
                                {snapshot.status !== 'creating' ? (
                                    <DashButton
                                        size="sm"
                                        className={confirming === snapshot.id ? 'text-status-down!' : ''}
                                        label={confirming === snapshot.id ? trans('Delete for good') : trans('Delete')}
                                        loading={deleting === snapshot.id}
                                        aria-label={trans('Delete :name', { name: snapshot.name })}
                                        onClick={() => remove(snapshot)}
                                    />
                                ) : null}
                            </div>
                        ))}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
