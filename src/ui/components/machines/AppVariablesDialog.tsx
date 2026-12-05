/** resources/js/components/machines/AppVariablesDialog.vue */
import { Link2, Plus, Undo2, X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { appButtonClasses } from '@/ui/lib/appButton';
import { describe, networkMessage, responseError } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';

type Variables = {
    names: { name: string; from: string | null; build: boolean }[];
    deployed: boolean;
};

type Draft = { name: string; value: string; isNew: boolean };

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

/** v-model:open → open / onOpenChange; emit('saved', jobId) → onSaved(jobId). */
export default function AppVariablesDialog({
    machineId,
    app,
    open,
    onOpenChange,
    onSaved,
}: {
    machineId: number;
    app: string;
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    onSaved?: (jobId: string | null) => void;
}) {
    const page = usePage<{ workspace: { slug: string } }>();

    // Wayfinder didn't encode parameters, so the Vue code encoded the app's
    // name itself; route() here encodes them already.
    const url = onWorkspace(
        appsRoutes.variables({
            workspace: page.props.workspace.slug,
            machine: machineId,
            service: app,
        }),
    ).url;
    const [variables, setVariables] = useState<Variables | null>(null);
    const [failedToLoad, setFailedToLoad] = useState<string | null>(null);
    const [drafts, setDrafts] = useState<Draft[]>([]);
    const [removing, setRemoving] = useState<Set<string>>(() => new Set());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Each open's load; an answer from an earlier one is dropped.
    const loading = useRef(0);

    async function load(): Promise<void> {
        const run = ++loading.current;
        setVariables(null);
        setFailedToLoad(null);
        const response = await fetch(url, {
            credentials: 'same-origin',
            headers: { Accept: 'application/json' },
        }).catch(() => null);
        if (!response?.ok) {
            const message = response ? await responseError(response) : networkMessage();
            if (run === loading.current) setFailedToLoad(message);

            return;
        }
        const body = (await response.json().catch(() => null)) as Variables | null;
        if (run !== loading.current) return;
        if (!body) {
            setFailedToLoad(describe(response.status, null));

            return;
        }
        setVariables(body);
    }

    const onOpen = useEffectEvent(() => {
        setDrafts([]);
        setRemoving(new Set());
        setError(null);
        void load();
    });

    // Vue: watch(open, ..., { immediate: true }), so it also runs on mount. The
    // reset starts a tick later, so it runs once under StrictMode's double effects.
    useEffect(() => {
        if (!open) return;
        const start = setTimeout(onOpen);
        return () => clearTimeout(start);
    }, [open]);

    function addDraft(): void {
        setDrafts((current) => [...current, { name: '', value: '', isNew: true }]);
    }

    function editDraft(name: string): void {
        setDrafts((current) => (current.some((d) => d.name === name) ? current : [...current, { name, value: '', isNew: false }]));
    }

    function updateDraft(index: number, change: Partial<Draft>): void {
        setDrafts((current) => current.map((d, i) => (i === index ? { ...d, ...change } : d)));
    }

    function toggleRemove(name: string): void {
        const next = new Set(removing);
        if (next.has(name)) next.delete(name);
        else {
            next.add(name);
            setDrafts((current) => current.filter((d) => d.name !== name));
        }
        setRemoving(next);
    }

    const set: Record<string, string> = {};
    for (const d of drafts) {
        if (d.name.trim() && (d.isNew || d.value !== '')) {
            set[d.name.trim()] = d.value;
        }
    }
    const changes = { set, remove: [...removing] };
    const changeCount = Object.keys(changes.set).length + changes.remove.length;

    async function save(event: FormEvent): Promise<void> {
        event.preventDefault();
        setBusy(true);
        setError(null);
        const response = await fetch(url, {
            method: 'PUT',
            credentials: 'same-origin',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'X-CSRF-TOKEN': csrf(),
            },
            body: JSON.stringify(changes),
        }).catch(() => null);
        setBusy(false);
        const body = (await response?.json().catch(() => null)) as {
            jobId?: string | null;
            message?: string;
            errors?: Record<string, string[]>;
        } | null;
        if (!response?.ok) {
            setError(response ? describe(response.status, body) : networkMessage());

            return;
        }
        onOpenChange?.(false);
        if (body?.jobId) {
            toast.success(trans('Deploying it again with the new settings.'));
        }
        onSaved?.(body?.jobId ?? null);
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-xl">
                <form className="flex max-h-[80dvh] flex-col" onSubmit={(e) => void save(e)}>
                    <div className="flex flex-col gap-1 p-5 pb-4">
                        <DialogTitle className="text-base/6 font-semibold">{trans(':name’s settings', { name: app })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                            {' ' + trans('Values are never shown again once saved. Type a new one to replace it. Saving deploys the app again with the change.') + ' '}
                        </DialogDescription>
                    </div>
                    <div className="min-h-0 flex-1 overflow-y-auto px-5">
                        {failedToLoad ? (
                            <p className="py-6 text-center text-[13px] text-(--ds-text-muted)">{failedToLoad}</p>
                        ) : variables === null ? (
                            <p className="py-6 text-center text-[13px] text-(--ds-text-muted)">{trans('Loading…')}</p>
                        ) : (
                            <>
                                <ul className="flex flex-col divide-y divide-(--ds-divider) rounded-[8px] border border-(color:--ds-divider)">
                                    {variables.names.map((item) => {
                                        const draftIndex = drafts.findIndex((d) => d.name === item.name);
                                        const removed = removing.has(item.name);

                                        return (
                                            <li key={item.name} className="flex items-center gap-2 px-3 py-2 text-[13px]">
                                                <span className={cn('min-w-0 flex-1 truncate font-ui-mono text-xs', removed && 'text-(--ds-text-faint) line-through')}>{item.name}</span>
                                                {item.from ? (
                                                    <span className="flex shrink-0 items-center gap-1 text-xs text-(--ds-text-muted)" title={trans('Written by the connection to :name', { name: item.from })}>
                                                        <Link2 className="size-3.5" strokeWidth={1.75} />
                                                        {item.from}
                                                    </span>
                                                ) : item.build ? (
                                                    <span className="shrink-0 text-xs text-(--ds-text-faint)">{trans('Set at build')}</span>
                                                ) : (
                                                    <>
                                                        {draftIndex !== -1 ? (
                                                            <Input
                                                                value={drafts[draftIndex].value}
                                                                onChange={(e) => updateDraft(draftIndex, { value: e.target.value })}
                                                                className="h-7 w-48 font-ui-mono text-xs"
                                                                placeholder={trans('New value')}
                                                                aria-label={trans('New value for :name', { name: item.name })}
                                                                autoComplete="off"
                                                            />
                                                        ) : !removed ? (
                                                            <button type="button" className={appButtonClasses('quiet', 'xs')} onClick={() => editDraft(item.name)}>
                                                                {trans('Replace')}
                                                            </button>
                                                        ) : null}
                                                        <button
                                                            type="button"
                                                            className={appButtonClasses('quiet', 'xs')}
                                                            aria-label={removed ? trans('Keep :name', { name: item.name }) : trans('Remove :name', { name: item.name })}
                                                            onClick={() => toggleRemove(item.name)}
                                                        >
                                                            {removed ? <Undo2 className="size-3.5" /> : <X className="size-3.5" />}
                                                        </button>
                                                    </>
                                                )}
                                            </li>
                                        );
                                    })}
                                    {drafts.map((draft, index) =>
                                        draft.isNew ? (
                                            <li key={'new' + index} className="flex items-center gap-2 px-3 py-2">
                                                <Input
                                                    value={draft.name}
                                                    onChange={(e) => updateDraft(index, { name: e.target.value })}
                                                    className="h-7 min-w-0 flex-1 font-ui-mono text-xs"
                                                    placeholder={trans('NAME')}
                                                    aria-label={trans('Setting name')}
                                                    autoComplete="off"
                                                />
                                                <Input
                                                    value={draft.value}
                                                    onChange={(e) => updateDraft(index, { value: e.target.value })}
                                                    className="h-7 w-48 font-ui-mono text-xs"
                                                    placeholder={trans('Value')}
                                                    aria-label={trans('Setting value')}
                                                    autoComplete="off"
                                                />
                                            </li>
                                        ) : null,
                                    )}
                                    {!variables.names.length && !drafts.length ? (
                                        <li className="px-3 py-3 text-[13px] text-(--ds-text-muted)">
                                            {variables.deployed ? trans('No settings yet.') : trans(':name hasn’t deployed yet, so it has no settings to change.', { name: app })}
                                        </li>
                                    ) : null}
                                </ul>
                                <button type="button" className={cn('mt-2', appButtonClasses('quiet', 'sm'))} onClick={addDraft}>
                                    <Plus className="size-3.5" />
                                    {trans('Add a setting')}
                                </button>
                            </>
                        )}
                        {error ? (
                            <p className="mt-3 text-[13px] text-(--ds-red)" role="alert">
                                {error}
                            </p>
                        ) : null}
                    </div>
                    <div className="mt-4 flex items-center justify-end gap-2 border-t border-(--ds-divider) px-5 py-4">
                        <span className="mr-auto text-xs text-(--ds-text-muted)">{changeCount === 0 ? '' : trans(':count to change', { count: String(changeCount) })}</span>
                        <button type="button" className={appButtonClasses('secondary')} onClick={() => onOpenChange?.(false)}>
                            {trans('Cancel')}
                        </button>
                        <button type="submit" className={appButtonClasses('primary')} disabled={busy || changeCount === 0}>
                            {trans('Save and deploy')}
                        </button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
