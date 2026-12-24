'use client';

/**
 * resources/js/components/workspace/shell/DropToDeploy.vue: drop a folder or a .zip anywhere on
 * the new dashboard to deploy it. Pick the machine, then the usual deploy dialog takes over with
 * the files already in it (packed, uploaded, looked at).
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import { archiveName, fromDrop } from '@/ui/components/deploy/zip';
import type { PickedFile } from '@/ui/components/deploy/zip';
import ReIcon from '@/ui/components/icons/ReIcon';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import type { ServiceTemplate } from '@/ui/components/workspace/DeployServiceDialog';
import { createDeployDrop, overlayCutout } from '@/ui/lib/fileDrag';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { Transition } from '@/ui/lib/transition';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import deployRoutes from '@/ui/routes/workspace/machines/deploy';
import type { WorkspaceAccess } from '@/ui/types';

const DeployServiceDialog = lazy(() => import('@/ui/components/workspace/DeployServiceDialog'));

type RailState = 'online' | 'offline' | 'restart' | 'waiting';
type RailMachine = { id: number; name: string; state: RailState };

const usable = (machine: RailMachine): boolean => machine.state === 'online' || machine.state === 'restart';

function stateLabel(state: RailState): string {
    if (state === 'online') return trans('Online');
    if (state === 'restart') return trans('Restart needed');
    if (state === 'offline') return trans('Offline');

    return trans('Not connected yet');
}

// Another dialog (like Deploy service, which takes drops itself) keeps its own drops.
function dialogOpen(): boolean {
    return document.querySelector('[role="dialog"][data-state="open"]') !== null;
}

function nameOf(files: PickedFile[]): string {
    if (files.length === 1) return files[0].file.name;
    const archive = archiveName(files);

    return archive === 'app.zip' ? trans(':count files', { count: String(files.length) }) : archive.replace(/\.zip$/, '');
}

export default function DropToDeploy() {
    const page = usePage<{
        workspace?: { slug: string };
        rail?: { machines: RailMachine[]; more: number } | null;
        workspaceAccess: WorkspaceAccess | null;
    }>();
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;
    const slug = page.props.workspace?.slug ?? '';
    const machines = page.props.rail?.machines ?? [];

    const [dragging, setDragging] = useState(false);
    const [cutout, setCutout] = useState<ReturnType<typeof overlayCutout>>(null);
    const [files, setFiles] = useState<PickedFile[] | null>(null);
    const [picking, setPicking] = useState(false);
    const [chosen, setChosen] = useState<number | null>(null);
    const [loading, setLoading] = useState(false);
    const [deploy, setDeploy] = useState<{ machineId: number; templates: ServiceTemplate[] } | null>(null);
    const [deployOpen, setDeployOpen] = useState(false);

    // With Ask AI open the overlay leaves the panel's column out, so the panel stays readable and keeps
    // its own drop state. The box is read from the open column itself, so it follows the panel being
    // resized or expanded.
    useEffect(() => {
        if (!dragging) return;
        const panel = document.getElementById('assistant-panel');
        const measure = () => {
            const box = panel?.getBoundingClientRect();
            setCutout(
                overlayCutout(
                    panel && box ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, inert: panel.inert } : null,
                    document.documentElement.clientWidth,
                ),
            );
        };
        const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
        if (panel) watcher?.observe(panel);
        measure();
        window.addEventListener('resize', measure);

        return () => {
            watcher?.disconnect();
            window.removeEventListener('resize', measure);
        };
    }, [dragging]);

    async function pick(data: DataTransfer | null): Promise<void> {
        const picked = await fromDrop(data);
        if (!picked.length) return;
        setFiles(picked);
        setChosen(machines.find(usable)?.id ?? null);
        setPicking(true);
    }

    // The window's drag events, and the Ask AI panel keeping its own drops, are in createDeployDrop.
    const latest = useRef({ canManage, pick });
    useEffect(() => {
        latest.current = { canManage, pick };
    });
    useEffect(
        () =>
            createDeployDrop({
                canManage: () => latest.current.canManage,
                dialogOpen,
                onChange: setDragging,
                onDrop: (data) => void latest.current.pick(data),
            }).listen(window),
        [],
    );

    const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(closing.current), []);

    // Cancelling while the templates load has to stop the deploy dialog from opening: it uploads the files at once.
    const request = useRef<AbortController | null>(null);
    useEffect(() => () => request.current?.abort(), []);

    function onPickingChange(open: boolean): void {
        setPicking(open);
        if (open) return;
        request.current?.abort();
        setLoading(false);
        setFiles(null);
    }

    function onDeployOpenChange(open: boolean): void {
        setDeployOpen(open);
        if (!open) {
            setFiles(null);
            closing.current = setTimeout(() => setDeploy(null), 300);
        }
    }

    async function proceed(): Promise<void> {
        if (chosen === null || loading) return;
        const controller = new AbortController();
        request.current = controller;
        setLoading(true);
        try {
            const response = await fetch(onWorkspace(deployRoutes.templates({ workspace: slug, machine: chosen })).url, {
                credentials: 'same-origin',
                headers: { Accept: 'application/json' },
                signal: controller.signal,
            });
            if (!response.ok) throw new Error(String(response.status));
            const { templates } = (await response.json()) as { templates?: ServiceTemplate[] };
            if (controller.signal.aborted) return;
            clearTimeout(closing.current);
            setDeploy({ machineId: chosen, templates: templates ?? [] });
            setPicking(false);
            setDeployOpen(true);
        } catch {
            if (!controller.signal.aborted) toast.error(trans('Couldn’t load the templates. Try again.'));
        } finally {
            if (!controller.signal.aborted) setLoading(false);
        }
    }

    const noneUsable = machines.length > 0 && !machines.some(usable);

    return (
        <>
            <Transition name="drop-to-deploy">
                {dragging ? (
                    <div
                        className="pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-black/35 p-6 backdrop-blur-[2px]"
                        style={cutout ?? undefined}
                        aria-hidden="true"
                    >
                        <div className="flex h-full max-h-[420px] w-full max-w-[640px] flex-col items-center justify-center gap-3 rounded-[18px] border-2 border-dashed border-dash-blue/70 bg-surface-main/95 text-center shadow-[0_24px_64px_-12px_rgb(0_0_0/0.45)]">
                            <span className="flex size-12 items-center justify-center rounded-[12px] bg-(--dash-blue-to) text-(--dash-blue-text) shadow-[inset_0_1px_0_rgb(255_255_255/0.25)]">
                                <ReIcon name="upload" size={22} />
                            </span>
                            <p className="text-[17px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Drop to deploy')}</p>
                            <p className="text-[13px]/5 text-fg-tertiary">{trans('A folder or a .zip. You pick the machine next.')}</p>
                        </div>
                    </div>
                ) : null}
            </Transition>

            <Dialog open={picking} onOpenChange={onPickingChange}>
                <DialogContent className="ds-modal workspace-panel gap-0 p-0 font-ui text-fg-primary sm:max-w-[440px]">
                    <div className="flex flex-col gap-1 px-5 pt-5 pb-3">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em]">{trans('Deploy :name', { name: nameOf(files ?? []) })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">{trans('Pick the machine it runs on.')}</DialogDescription>
                    </div>

                    {machines.length ? (
                        <div className="flex max-h-[320px] flex-col gap-0.5 overflow-y-auto px-3 pb-3" role="radiogroup" aria-label={trans('Machine')}>
                            {machines.map((machine) => (
                                <button
                                    key={machine.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={chosen === machine.id}
                                    disabled={!usable(machine)}
                                    className={cn(
                                        'flex h-10 w-full items-center gap-3 rounded-[9px] px-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-(--ds-ring) enabled:cursor-pointer enabled:hover:bg-surface-hover disabled:opacity-50',
                                        chosen === machine.id && 'bg-surface-hover ring-[0.5px] ring-edge-strong',
                                    )}
                                    onClick={() => setChosen(machine.id)}
                                >
                                    <span
                                        className={cn(
                                            'flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px]',
                                            chosen === machine.id ? 'border-dash-blue' : 'border-edge-strong',
                                        )}
                                        aria-hidden="true"
                                    >
                                        {chosen === machine.id ? <span className="size-2 rounded-full bg-dash-blue" /> : null}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate text-[13.5px]/5 text-fg-primary">{machine.name}</span>
                                    <span className="shrink-0 text-[12px]/4 text-fg-muted">{stateLabel(machine.state)}</span>
                                </button>
                            ))}
                        </div>
                    ) : (
                        <p className="px-5 pb-4 text-[13px]/5 text-fg-tertiary">{trans('No machines yet')}</p>
                    )}

                    <div className="flex items-center gap-3 border-t-[0.5px] border-edge-row px-5 py-3">
                        <p className={cn('min-w-0 flex-1 text-[12px]/4 text-fg-muted', noneUsable && 'text-status-pending')}>
                            {noneUsable ? trans('Deploying needs a machine that is online') : trans('Dependencies and build folders are left out.')}
                        </p>
                        <DashButton label={trans('Cancel')} onClick={() => onPickingChange(false)} />
                        <DashButton variant="primary" label={trans('Continue')} loading={loading} disabled={chosen === null} onClick={() => void proceed()} />
                    </div>
                </DialogContent>
            </Dialog>

            {deploy ? (
                <Suspense fallback={null}>
                    <DeployServiceDialog
                        open={deployOpen}
                        onOpenChange={onDeployOpenChange}
                        templates={deploy.templates}
                        machineId={deploy.machineId}
                        files={files}
                        onDeployed={() => router.reload()}
                    />
                </Suspense>
            ) : null}
        </>
    );
}
