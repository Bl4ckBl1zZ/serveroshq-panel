/** resources/js/components/integrations/OpenBaoPaths.vue */
import { type FormEvent, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import openBaoPathRoutes from '@/ui/routes/workspace/integrations/openbao-paths';
import type { Workspace } from '@/ui/types';

type Props = {
    paths: string[];
    /** Saved before the mount was changed: they allow nothing. */
    stale: string[];
    mount: string;
    kv: number;
    integrationId: number;
};

export default function OpenBaoPaths({ paths, stale, mount, kv, integrationId }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const [editing, setEditing] = useState(false);
    const [text, setText] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const lines = text.split('\n').filter((line) => line.trim() !== '');
    // Emptying a list that had paths opens every path again: say so before it's saved.
    const clearing = paths.length > 0 && lines.length === 0;

    function open(next: boolean): void {
        if (next) {
            setError(null);
            setText(paths.join('\n'));
        }
        setEditing(next);
    }

    function save(event: FormEvent): void {
        event.preventDefault();
        setSaving(true);
        router.put(
            onWorkspace(openBaoPathRoutes.update({ workspace: page.props.workspace.slug, integration: integrationId })).url,
            { paths: lines },
            {
                preserveScroll: true,
                onSuccess: () => setEditing(false),
                onError: (errors) => setError(errors.paths ?? Object.entries(errors).find(([key]) => key.startsWith('paths.'))?.[1] ?? null),
                onFinish: () => setSaving(false),
            },
        );
    }

    return (
        <>
            <section className="flex flex-col gap-2 border-t-[0.5px] border-edge-tabs pt-[18px]" aria-label={trans('Allowed paths')}>
                <div className="flex items-center gap-2">
                    <h2 className="flex-1 text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('Allowed paths')}</h2>
                    <DashButton size="sm" label={trans('Edit')} onClick={() => open(true)} />
                </div>
                {paths.length === 0 ? (
                    <p className="text-[12px]/4 text-fg-muted">{trans('Any path its sign-in can read. Anyone who can deploy can point a setting at any of those secrets.')}</p>
                ) : (
                    <ul className="flex flex-col gap-1">
                        {paths.map((path) => (
                            <li key={path} className="flex min-w-0 items-baseline gap-2 text-[12px]/4">
                                <span className={cn('truncate font-ui-mono', stale.includes(path) ? 'text-fg-muted line-through' : 'text-fg-secondary')}>{path}</span>
                                {stale.includes(path) ? <span className="shrink-0 text-status-pending">{trans('Not in :mount, allows nothing', { mount })}</span> : null}
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <Dialog open={editing} onOpenChange={open}>
                <DialogContent className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[420px]">
                    <form className="flex flex-col" onSubmit={save}>
                        <div className="flex flex-col gap-0.5 px-5 pt-[18px] pb-4">
                            <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em]">{trans('Allowed paths')}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                                {trans('App settings can only point at secrets under these paths, one per line. Leave it empty to allow any path the sign-in can read.')}
                            </DialogDescription>
                        </div>
                        <div className="flex flex-col gap-1.5 px-5 pb-[18px]">
                            <textarea
                                value={text}
                                onChange={(event) => setText(event.target.value)}
                                rows={4}
                                spellCheck={false}
                                autoFocus
                                aria-label={trans('Allowed paths')}
                                aria-invalid={error !== null}
                                placeholder={`${mount}/apps`}
                                className="min-h-[88px] w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 py-1.5 font-ui-mono text-[12px]/[18px] text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]"
                            />
                            {kv === 2 ? (
                                <p className="text-[12px]/4 text-fg-muted">
                                    {trans('On this mount :mount/data is the secret named data, not the whole mount. Write :mount for the whole mount.', { mount })}
                                </p>
                            ) : null}
                            {stale.length ? (
                                <p className="text-[12px]/4 text-status-pending">
                                    {trans('Paths not in :mount are from before its mount changed and allow nothing. You can save with them or take them out.', { mount })}
                                </p>
                            ) : null}
                            {clearing ? <p className="text-[12px]/4 text-status-pending">{trans('With no paths, settings can point at any secret the sign-in can read.')}</p> : null}
                            {error ? (
                                <span className="text-[12px]/4 text-status-down" role="alert">
                                    {error}
                                </span>
                            ) : null}
                        </div>
                        <div className="flex justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                            <DashButton label={trans('Cancel')} onClick={() => open(false)} />
                            <DashButton type="submit" variant="primary" label={trans('Save')} loading={saving} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
