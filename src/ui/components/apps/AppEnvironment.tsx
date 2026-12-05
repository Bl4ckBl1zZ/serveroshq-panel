/** resources/js/components/apps/AppEnvironment.vue */
import { X } from 'lucide-react';
import { useState } from 'react';
import type { AppDeploy, AppVariableFlags } from '@/ui/components/apps/appTypes';
import { fieldErrors, sendJson, shortSha } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashTray from '@/ui/components/dash/DashTray';
import type { LinkedDatabase } from '@/ui/components/service/serviceTypes';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { describe, errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';

type Props = {
    deploy: AppDeploy;
    linked: LinkedDatabase;
    workspaceSlug: string;
    machineId: number;
    canManage: boolean;
    online: boolean;
    onDeployed?: (jobId: string, deploy: AppDeploy) => void;
};

type Flags = { build: boolean; runtime: boolean };
type Pending = {
    values: Record<string, string>;
    flags: Record<string, Flags>;
    remove: string[];
    added: string[];
};

type Row = AppVariableFlags & {
    state: 'new' | 'changed' | 'removed' | null;
};

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PUBLIC = /^(NEXT_PUBLIC_|VITE_|NUXT_PUBLIC_|PUBLIC_|REACT_APP_|EXPO_PUBLIC_|GATSBY_)/;

/** A map keyed by variable names, with no inherited keys (a variable can be called toString or __proto__). */
function dict<T>(from: Record<string, T> = {}): Record<string, T> {
    return Object.assign(Object.create(null) as Record<string, T>, from);
}

function empty(): Pending {
    return { values: dict(), flags: dict(), remove: [], added: [] };
}

function clone(pending: Pending): Pending {
    return {
        values: dict(pending.values),
        flags: dict(pending.flags),
        remove: [...pending.remove],
        added: [...pending.added],
    };
}

export default function AppEnvironment({ deploy, linked, workspaceSlug, machineId, canManage, online, onDeployed }: Props) {
    const [pending, setPending] = useState<Pending>(empty);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    function update(change: (next: Pending) => void): void {
        const next = clone(pending);
        change(next);
        setPending(next);
    }

    const variables = deploy.build.variables;
    const known = new Map(variables.map((variable) => [variable.name, variable]));
    const old = !deploy.canDeployBuild;
    const editable = canManage && !saving;

    const rows: Row[] = (() => {
        const list: Row[] = variables.map((variable) => {
            const flags = pending.flags[variable.name];
            const removed = pending.remove.includes(variable.name);
            const changed = variable.name in pending.values || (flags !== undefined && (flags.build !== variable.build || flags.runtime !== variable.runtime));

            return {
                ...variable,
                ...flags,
                state: removed ? 'removed' : changed ? 'changed' : null,
            };
        });
        for (const name of pending.added) {
            list.push({
                name,
                ...(pending.flags[name] ?? { build: true, runtime: true }),
                from: null,
                auto: false,
                state: 'new',
            });
        }

        return list;
    })();

    const changeCount = rows.filter((row) => row.state !== null).length;

    function flagsOf(name: string): Flags {
        const variable = known.get(name);

        return pending.flags[name] ?? (variable ? { build: variable.build, runtime: variable.runtime } : { build: true, runtime: true });
    }

    function flaggable(row: Row): boolean {
        return editable && !old && !row.from && !row.auto && row.state !== 'removed';
    }

    function setFlag(row: Row, which: keyof Flags, on: boolean): void {
        if (!flaggable(row)) return;
        const name = row.name;
        const next = { ...flagsOf(name), [which]: on };
        if (!next.build && !next.runtime) return;
        update((p) => {
            p.flags[name] = next;
        });
    }

    function remove(name: string): void {
        if (pending.added.includes(name)) {
            update((p) => {
                p.added = p.added.filter((n) => n !== name);
                delete p.values[name];
                delete p.flags[name];
            });

            return;
        }
        update((p) => {
            delete p.values[name];
            p.remove.push(name);
        });
    }

    function undo(name: string): void {
        update((p) => {
            p.remove = p.remove.filter((n) => n !== name);
            delete p.values[name];
            delete p.flags[name];
        });
    }

    function discard(): void {
        setPending(empty());
        setError(null);
    }

    /* Add or change one */
    const [editing, setEditing] = useState<{ name: string; isNew: boolean } | null>(null);
    const [editOpen, setEditOpenState] = useState(false);
    const [editName, setEditName] = useState('');
    const [editValue, setEditValue] = useState('');
    const [editFlags, setEditFlags] = useState<Flags>({ build: true, runtime: true });
    const [editError, setEditError] = useState<string | null>(null);

    function setEditOpen(open: boolean): void {
        setEditOpenState(open);
        if (!open) setEditing(null);
    }

    function openAdd(): void {
        setEditing({ name: '', isNew: true });
        setEditName('');
        setEditValue('');
        setEditFlags({ build: true, runtime: true });
        setEditError(null);
        setEditOpenState(true);
    }

    function openEdit(name: string): void {
        const isNew = pending.added.includes(name);
        setEditing({ name, isNew });
        setEditName(name);
        setEditValue(pending.values[name] ?? '');
        setEditFlags({ ...flagsOf(name) });
        setEditError(null);
        setEditOpenState(true);
    }

    function toggleEdit(which: keyof Flags, on: boolean): void {
        if (old) return;
        const next = { ...editFlags, [which]: on };
        if (!next.build && !next.runtime) return;
        setEditFlags(next);
    }

    const editPublic = PUBLIC.test(editName.trim()) && !editFlags.build;

    function applyEdit(): void {
        const current = editing;
        if (!current) return;
        const name = editName.trim();
        const next = clone(pending);
        if (current.isNew && current.name === '') {
            if (!NAME.test(name)) {
                setEditError(trans('Use letters, digits and underscores, not starting with a digit.'));

                return;
            }
            if ((known.has(name) && !next.remove.includes(name)) || next.added.includes(name)) {
                setEditError(
                    trans(':name is already there. Edit it instead.', {
                        name,
                    }),
                );

                return;
            }
            if (known.get(name)?.from) {
                setEditError(trans(':name comes from a connection. Disconnect it to set it yourself.', { name }));

                return;
            }
            if (next.remove.includes(name)) {
                next.remove = next.remove.filter((n) => n !== name);
            } else {
                next.added.push(name);
            }
        }
        if (editValue !== '' || (current.isNew && current.name === '')) {
            next.values[name] = editValue;
        }
        const before = known.get(name);
        const flags = { ...editFlags };
        if (!before || before.build !== flags.build || before.runtime !== flags.runtime || next.flags[name]) {
            next.flags[name] = flags;
        }
        setPending(next);
        setEditOpen(false);
    }

    /* Paste a .env */
    const [pasteOpen, setPasteOpen] = useState(false);
    const [pasteText, setPasteText] = useState('');
    const [pasteReplace, setPasteReplace] = useState(false);
    const [pasteError, setPasteError] = useState<string | null>(null);

    function openPaste(): void {
        setPasteText('');
        setPasteReplace(false);
        setPasteError(null);
        setPasteOpen(true);
    }

    function body(): Record<string, unknown> {
        const out: Record<string, unknown> = {};
        if (Object.keys(pending.values).length) {
            out.set = { ...pending.values };
        }
        if (pending.remove.length) out.remove = [...pending.remove];
        const flags = dict<string>();
        for (const [name, value] of Object.entries(pending.flags)) {
            if (pending.remove.includes(name)) continue;
            const before = known.get(name);
            if (before && before.build === value.build && before.runtime === value.runtime) {
                continue;
            }
            flags[name] = value.build && value.runtime ? 'both' : value.build ? 'build' : 'runtime';
        }
        if (Object.keys(flags).length) out.env_flags = flags;

        return out;
    }

    async function save(extra: Record<string, unknown> = {}): Promise<boolean> {
        if (saving) return false;
        setSaving(true);
        setError(null);
        try {
            const answer = await sendJson(
                onWorkspace(
                    appsRoutes.env({
                        workspace: workspaceSlug,
                        machine: machineId,
                        service: deploy.service,
                    }),
                ).url,
                'PUT',
                { ...body(), ...extra },
            );
            if (answer.status === 422) {
                const errors = fieldErrors(answer.body);
                if (errors.dotenv && 'dotenv' in extra) {
                    setPasteError(errors.dotenv);
                } else {
                    setError(Object.values(errors)[0] ?? describe(answer.status, answer.body));
                }

                return false;
            }
            if (!answer.ok) {
                setError(describe(answer.status, answer.body));

                return false;
            }
            setPending(empty());
            const next = answer.body.deploy as AppDeploy;
            if (typeof answer.body.jobId === 'string') {
                onDeployed?.(answer.body.jobId, next);
            } else {
                toast.info(trans('Nothing changed.'));
            }

            return true;
        } catch (cause) {
            setError(errorMessage(cause));

            return false;
        } finally {
            setSaving(false);
        }
    }

    async function savePaste(): Promise<void> {
        setPasteError(null);
        if (await save({ dotenv: pasteText, replace: pasteReplace })) {
            setPasteOpen(false);
        }
    }

    const what = (() => {
        const live = shortSha(deploy.liveCommit);
        const app = deploy.service;

        return live ? trans('Saving deploys :app again on :sha with these settings. Build settings get a fresh build.', { app, sha: live }) : trans('Saving deploys :app again with these settings.', { app });
    })();

    const flagTitle = old ? (deploy.update ?? undefined) : undefined;

    return (
        <>
            <div className="flex flex-col gap-3">
                <DashTray
                    icon="key-fill"
                    title={trans('Environment variables')}
                    actions={
                        canManage ? (
                            <>
                                <DashButton size="sm" label={trans('Paste .env')} disabled={!editable} onClick={openPaste} />
                                <DashButton size="sm" label={trans('Add variable')} disabled={!editable} onClick={openAdd} />
                            </>
                        ) : undefined
                    }
                >
                    <div className="px-[18px] pt-1 pb-1">
                        {rows.map((row) => (
                            <div key={row.name} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b-[0.5px] border-edge-tabs py-1.5 last:border-b-0">
                                <span className={cn('w-[220px] shrink-0 truncate font-ui-mono text-[12px]/4 max-sm:w-full', row.state === 'removed' ? 'text-fg-faint line-through' : 'text-fg-primary')} title={row.name}>
                                    {row.name}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-[12px]/4 tracking-[-0.005em]">
                                    {row.from ? (
                                        <>
                                            <span className="text-fg-secondary">{trans('From') + ' '}</span>
                                            {linked?.url && linked.name === row.from ? (
                                                <a href={linked.url} className="text-fg-secondary underline decoration-from-font underline-offset-2 hover:text-fg-primary">
                                                    {trans(':name on :machine', {
                                                        name: row.from,
                                                        machine: linked.machine,
                                                    })}
                                                </a>
                                            ) : (
                                                <span className="text-fg-secondary">{row.from}</span>
                                            )}
                                        </>
                                    ) : row.auto ? (
                                        <span className="text-fg-muted">{trans('Set by ServerOS')}</span>
                                    ) : row.name in pending.values ? (
                                        <span className="font-medium text-dash-blue">{row.state === 'new' ? trans('New') : trans('New value')}</span>
                                    ) : row.state === 'removed' ? (
                                        <span className="font-medium text-status-down">{trans('Removed')}</span>
                                    ) : (
                                        <span className="font-ui-mono text-fg-muted" title={trans('Values are never shown here')}>
                                            ••••••••••••
                                        </span>
                                    )}
                                    {PUBLIC.test(row.name) && !row.build && row.state !== 'removed' ? <span className="ml-2 text-fg-muted">{trans('Public settings need Build')}</span> : null}
                                </span>
                                <span className="flex shrink-0 items-center gap-3 text-[12px]/4 text-fg-secondary" title={flagTitle}>
                                    <label className="flex items-center gap-1.5">
                                        <DashCheckbox value={row.build} label={trans('Build')} className={cn(!flaggable(row) && 'pointer-events-none opacity-50')} onValueChange={(on) => setFlag(row, 'build', on)} />
                                        {trans('Build')}
                                    </label>
                                    <label className="flex items-center gap-1.5">
                                        <DashCheckbox value={row.runtime} label={trans('Runtime')} className={cn(!flaggable(row) && 'pointer-events-none opacity-50')} onValueChange={(on) => setFlag(row, 'runtime', on)} />
                                        {trans('Runtime')}
                                    </label>
                                </span>
                                {canManage ? (
                                    <span className="flex w-[92px] shrink-0 items-center justify-end gap-1">
                                        {!row.from && !row.auto ? (
                                            row.state === 'removed' ? (
                                                <DashButton size="sm" label={trans('Undo')} disabled={!editable} onClick={() => undo(row.name)} />
                                            ) : (
                                                <>
                                                    <DashButton size="sm" label={trans('Edit')} disabled={!editable} onClick={() => openEdit(row.name)} />
                                                    <button
                                                        type="button"
                                                        className="flex size-7 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:opacity-50"
                                                        aria-label={trans('Remove :name', { name: row.name })}
                                                        disabled={!editable}
                                                        onClick={() => remove(row.name)}
                                                    >
                                                        <X className="size-3.5" strokeWidth={1.75} />
                                                    </button>
                                                </>
                                            )
                                        ) : null}
                                    </span>
                                ) : null}
                            </div>
                        ))}
                        {rows.length === 0 ? <p className="py-3 text-[13px]/5 text-fg-muted">{trans('No variables yet. Add one, or paste a .env file. Each is given to the build and the running app unless you untick one.')}</p> : null}
                    </div>
                </DashTray>

                {canManage && (changeCount > 0 || error) ? (
                    <div className="dash-card sticky bottom-4 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 px-[18px] py-3 shadow-lg">
                        <p className="min-w-0 flex-1 text-[12.5px]/[18px] text-fg-secondary">
                            {error ? (
                                <span className="block text-status-down" role="alert">
                                    {error}
                                </span>
                            ) : (
                                <>
                                    {changeCount === 1
                                        ? trans('1 change.')
                                        : trans(':count changes.', {
                                              count: String(changeCount),
                                          })}{' '}
                                    {what}
                                </>
                            )}
                        </p>
                        <DashButton size="sm" label={trans('Discard')} disabled={saving} onClick={discard} />
                        <DashButton
                            size="sm"
                            variant="primary"
                            label={trans('Save and deploy')}
                            loading={saving}
                            disabled={changeCount === 0 || !online || deploy.deploying !== null}
                            title={deploy.deploying ? trans('Wait for the deploy that’s running to finish.') : undefined}
                            onClick={() => void save()}
                        />
                    </div>
                ) : null}
            </div>

            <Dialog open={editOpen} onOpenChange={setEditOpen}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{editing?.name ? editing.name : trans('Add a variable')}</DialogTitle>
                        <DialogDescription>
                            {editing?.name && !editing.isNew ? trans('Values are never shown. Type a new one to replace it, or leave it empty to keep it.') : trans('It’s added when you save. Values can run over several lines.')}
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            applyEdit();
                        }}
                    >
                        {!editing?.name ? (
                            <div className="grid gap-2">
                                <label htmlFor="env-name" className="text-[13px]/5">
                                    {trans('Name')}
                                </label>
                                <div className="dash-field">
                                    <input
                                        id="env-name"
                                        value={editName}
                                        onChange={(event) => setEditName(event.target.value)}
                                        className="font-ui-mono"
                                        placeholder="API_KEY"
                                        autoComplete="off"
                                        spellCheck={false}
                                        maxLength={128}
                                        autoFocus
                                    />
                                </div>
                            </div>
                        ) : null}
                        <div className="grid gap-2">
                            <label htmlFor="env-value" className="text-[13px]/5">
                                {trans('Value')}
                            </label>
                            <div className="dash-field h-auto! items-start py-2">
                                <textarea
                                    id="env-value"
                                    value={editValue}
                                    onChange={(event) => setEditValue(event.target.value)}
                                    rows={4}
                                    className="min-h-20 resize-y font-ui-mono text-[12.5px]/5"
                                    placeholder={editing?.name && !editing.isNew ? trans('Leave empty to keep the value it has') : ''}
                                    autoComplete="off"
                                    spellCheck={false}
                                />
                            </div>
                        </div>
                        <div className="flex flex-col gap-2" title={flagTitle}>
                            <label className="flex items-start gap-2.5 text-[13px]/5 text-fg-secondary">
                                <DashCheckbox
                                    value={editFlags.runtime}
                                    className={cn('mt-0.5', (old || (editFlags.runtime && !editFlags.build)) && 'pointer-events-none opacity-50')}
                                    label={trans('Runtime')}
                                    onValueChange={(on) => toggleEdit('runtime', on)}
                                />
                                <span className="flex flex-col">
                                    <span className="text-fg-primary">{trans('The running app')}</span>
                                    <span className="text-[12px]/4 text-fg-muted">{trans('Set in its container as it runs.')}</span>
                                </span>
                            </label>
                            <label className="flex items-start gap-2.5 text-[13px]/5 text-fg-secondary">
                                <DashCheckbox
                                    value={editFlags.build}
                                    className={cn('mt-0.5', (old || (editFlags.build && !editFlags.runtime)) && 'pointer-events-none opacity-50')}
                                    label={trans('Build')}
                                    onValueChange={(on) => toggleEdit('build', on)}
                                />
                                <span className="flex flex-col">
                                    <span className="text-fg-primary">{trans('The build')}</span>
                                    <span className="text-[12px]/4 text-fg-muted">{trans('Readable while it builds, as a Dockerfile ARG or by Railpack.')}</span>
                                </span>
                            </label>
                            {editPublic ? <p className="text-[12px]/4 text-fg-muted">{trans('Settings like this one are built into the page, so the build needs it.')}</p> : null}
                        </div>
                        {editError ? (
                            <p className="text-[12px]/4 text-status-down" role="alert">
                                {editError}
                            </p>
                        ) : null}
                        <div className="flex justify-end gap-2">
                            <DashButton size="sm" label={trans('Cancel')} onClick={() => setEditOpen(false)} />
                            <DashButton size="sm" type="submit" variant="primary" label={editing?.name ? trans('Done') : trans('Add')} disabled={!editing?.name && !editName.trim()} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={pasteOpen} onOpenChange={setPasteOpen}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>{trans('Paste a .env file')}</DialogTitle>
                        <DialogDescription>
                            {trans('Lines like NAME=value. Quotes, export and # comments work, and quoted values can run over several lines. Saving deploys :app again.', { app: deploy.service })}
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void savePaste();
                        }}
                    >
                        <div className="dash-field h-auto! items-start py-2">
                            <textarea
                                value={pasteText}
                                onChange={(event) => setPasteText(event.target.value)}
                                rows={12}
                                className="min-h-56 resize-y font-ui-mono text-[12.5px]/5"
                                aria-label={trans('.env file')}
                                placeholder={'APP_ENV=production\nAPP_KEY=base64:…'}
                                autoComplete="off"
                                spellCheck={false}
                                autoFocus
                            />
                        </div>
                        <label className="flex items-start gap-2.5 text-[13px]/5 text-fg-secondary">
                            <DashCheckbox value={pasteReplace} onValueChange={setPasteReplace} className="mt-0.5" />
                            <span className="flex flex-col">
                                <span className="text-fg-primary">{trans('Remove the ones it leaves out')}</span>
                                <span className="text-[12px]/4 text-fg-muted">{trans('Off: variables you don’t paste stay as they are. Ones from a connection always stay.')}</span>
                            </span>
                        </label>
                        {changeCount > 0 ? <p className="text-[12px]/4 text-fg-muted">{trans('Your other changes on this page are saved with it.')}</p> : null}
                        {pasteError ? (
                            <p className="text-[12px]/4 text-status-down" role="alert">
                                {pasteError}
                            </p>
                        ) : null}
                        <div className="flex justify-end gap-2">
                            <DashButton size="sm" label={trans('Cancel')} onClick={() => setPasteOpen(false)} />
                            <DashButton size="sm" type="submit" variant="primary" label={trans('Save and deploy')} loading={saving} disabled={!pasteText.trim() || !online || deploy.deploying !== null} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
