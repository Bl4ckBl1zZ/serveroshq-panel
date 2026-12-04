/** resources/js/pages/workspace/settings/Tags.vue */
import { Check, Ellipsis, Plus, Search } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import TagChip from '@/ui/components/tags/TagChip';
import { colorLabel, scopeOf, tagColorVar } from '@/ui/components/tags/tags';
import type { Tag, TagColor } from '@/ui/components/tags/tags';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import Tile from '@/ui/components/workspace/Tile';
import { trans } from '@/ui/lib/i18n';
import { Head, router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import tagRoutes from '@/ui/routes/workspace/tags';
import type { Workspace } from '@/ui/types';

type Row = Tag & { machines: number; projects: number };

type Props = {
    workspace: Workspace;
    canManage: boolean;
    colors: string[];
    tags: Row[];
};

function count(n: number, one: string, many: string): string {
    return n === 1 ? trans(one) : trans(many, { count: String(n) });
}

const th = 'px-3 py-2.5 text-left text-[12px]/4 font-medium max-sm:px-2';
const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';

export default function Tags({ workspace, canManage, colors, tags }: Props) {
    const [query, setQuery] = useState('');
    const needle = query.trim().toLowerCase();
    const shown = !needle ? tags : tags.filter((tag) => [tag.name, tag.description ?? ''].join(' ').toLowerCase().includes(needle));

    /* New and edit share one dialog. */
    const [open, setOpen] = useState(false);
    const [editing, setEditing] = useState<Row | null>(null);
    const [name, setName] = useState('');
    const [color, setColor] = useState('gray');
    const [description, setDescription] = useState('');
    const [saving, setSaving] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});

    function newTag(): void {
        setEditing(null);
        setName('');
        setColor(colors[0] ?? 'gray');
        setDescription('');
        setErrors({});
        setOpen(true);
    }

    function edit(tag: Row): void {
        setEditing(tag);
        setName(tag.name);
        setColor(tag.color);
        setDescription(tag.description ?? '');
        setErrors({});
        setOpen(true);
    }

    const typedScope = scopeOf(name);

    function save(e: FormEvent): void {
        e.preventDefault();
        const payload = {
            name: name.trim(),
            color,
            description: description.trim() || null,
        };
        const options = {
            preserveScroll: true,
            preserveState: true,
            onStart: () => setSaving(true),
            onFinish: () => setSaving(false),
            onError: (bag: Record<string, string>) => setErrors(bag),
            onSuccess: () => setOpen(false),
        };
        if (editing) {
            router.patch(onWorkspace(tagRoutes.update({ workspace: workspace.slug, tag: editing.id })).url, payload, options);
        } else {
            router.post(onWorkspace(tagRoutes.store(workspace.slug)).url, payload, options);
        }
    }

    /* Merge one tag into another. */
    const [merging, setMerging] = useState<Row | null>(null);
    const [mergeInto, setMergeInto] = useState<number | null>(null);
    const [mergeBusy, setMergeBusy] = useState(false);
    const [mergeError, setMergeError] = useState<string | undefined>();

    const mergeOptions = tags.filter((tag) => tag.id !== merging?.id).map((tag) => ({ value: tag.id, label: tag.name }));
    const mergeTarget = tags.find((tag) => tag.id === mergeInto) ?? null;

    function startMerge(tag: Row): void {
        setMerging(tag);
        setMergeInto(null);
        setMergeError(undefined);
    }

    function merge(e: FormEvent): void {
        e.preventDefault();
        if (!merging || mergeInto === null) return;
        router.post(
            onWorkspace(tagRoutes.merge({ workspace: workspace.slug, tag: merging.id })).url,
            { into: mergeInto },
            {
                preserveScroll: true,
                preserveState: true,
                onStart: () => setMergeBusy(true),
                onFinish: () => setMergeBusy(false),
                onError: (bag) => setMergeError(bag.into ?? Object.values(bag)[0] ?? trans('That didn’t work.')),
                onSuccess: () => setMerging(null),
            },
        );
    }

    /* Delete. */
    const [removing, setRemoving] = useState<Row | null>(null);
    const [removeBusy, setRemoveBusy] = useState(false);

    function remove(e: FormEvent): void {
        e.preventDefault();
        if (!removing) return;
        router.delete(onWorkspace(tagRoutes.destroy({ workspace: workspace.slug, tag: removing.id })).url, {
            preserveScroll: true,
            preserveState: true,
            onStart: () => setRemoveBusy(true),
            onFinish: () => setRemoveBusy(false),
            onError: (bag) => toast.error(Object.values(bag)[0] ?? trans('That didn’t work.')),
            onSuccess: () => setRemoving(null),
        });
    }

    return (
        <>
            <Head title={trans('Tags')} />

            <div className="flex flex-col">
                <Tile
                    title={trans('Tags')}
                    description={trans('Label machines and projects, then filter by them. Policies and status pages can follow a tag.')}
                    icon="tag-fill"
                    padded={false}
                    actions={
                        canManage ? (
                            <AppButton size="sm" onClick={newTag}>
                                <Plus className="size-3.5" strokeWidth={2} />
                                {trans('New tag')}
                            </AppButton>
                        ) : undefined
                    }
                >
                    {!tags.length ? (
                        <div className="flex flex-col items-center gap-1 px-5 py-10 text-center">
                            <p className="text-[13.5px]/5 font-medium">{trans('No tags yet')}</p>
                            <p className="max-w-sm text-[13px]/5 text-(--ds-text-muted)">
                                {canManage
                                    ? trans('Make one here, or add one to a machine or project. Something like client-acme or team:infra.')
                                    : trans('Someone who manages machines can make them here.')}
                            </p>
                            {canManage ? (
                                <AppButton size="sm" className="mt-3" onClick={newTag}>
                                    <Plus className="size-3.5" strokeWidth={2} />
                                    {trans('New tag')}
                                </AppButton>
                            ) : null}
                        </div>
                    ) : (
                        <>
                            {tags.length > 8 ? (
                                <div className="border-b border-(--ds-divider) px-5 py-2.5">
                                    <label className="flex h-8 max-w-xs items-center gap-2 rounded-[8px] border border-(--ds-border-strong) bg-(--ds-field) px-2.5">
                                        <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                                        <span className="sr-only">{trans('Search tags')}</span>
                                        <input
                                            value={query}
                                            onChange={(e) => setQuery(e.target.value)}
                                            className="min-w-0 grow bg-transparent text-[13px]/4 outline-none placeholder:text-(--ds-text-faint)"
                                            placeholder={trans('Search tags')}
                                            spellCheck="false"
                                            autoComplete="off"
                                        />
                                    </label>
                                </div>
                            ) : null}

                            <div className="overflow-x-auto">
                                <table className="w-full text-[13px]/5 sm:min-w-[560px]">
                                    <thead>
                                        <tr className="text-(--ds-text-muted)">
                                            <th className={cn(th, 'pl-5 max-sm:pl-4')}>{trans('Tag')}</th>
                                            <th className={cn(th, 'max-sm:hidden')}>{trans('Description')}</th>
                                            <th className={cn(th, 'text-right')}>{trans('Machines')}</th>
                                            <th className={cn(th, 'text-right')}>{trans('Projects')}</th>
                                            <th className={cn(th, 'w-10 pr-5 max-sm:pr-2')}>
                                                <span className="sr-only">{trans('Actions')}</span>
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {shown.map((tag) => (
                                            <tr key={tag.id} className="border-t border-(--ds-divider)">
                                                <td className="px-3 py-2.5 pl-5 max-sm:px-2 max-sm:pl-4">
                                                    <TagChip name={tag.name} color={tag.color} />
                                                </td>
                                                <td className="max-w-72 truncate px-3 py-2.5 text-(--ds-text-secondary) max-sm:hidden" title={tag.description ?? undefined}>
                                                    {tag.description ? <span>{tag.description}</span> : <span className="text-(--ds-text-faint)">–</span>}
                                                </td>
                                                <td className="px-3 py-2.5 text-right text-(--ds-text-secondary) tabular-nums max-sm:px-2">{tag.machines}</td>
                                                <td className="px-3 py-2.5 text-right text-(--ds-text-secondary) tabular-nums max-sm:px-2">{tag.projects}</td>
                                                <td className="px-3 py-1.5 pr-5 text-right max-sm:px-1 max-sm:pr-2">
                                                    {canManage ? (
                                                        <DropdownMenu>
                                                            <DropdownMenuTrigger asChild>
                                                                <AppButton size="sm" variant="quiet" aria-label={trans('Actions for :name', { name: tag.name })}>
                                                                    <Ellipsis className="size-4" />
                                                                </AppButton>
                                                            </DropdownMenuTrigger>
                                                            <DropdownMenuContent className="ds-modal min-w-44 font-ui" align="end">
                                                                <DropdownMenuItem onSelect={() => edit(tag)}>{trans('Edit')}</DropdownMenuItem>
                                                                <DropdownMenuItem disabled={tags.length < 2} onSelect={() => startMerge(tag)}>
                                                                    {trans('Merge into…')}
                                                                </DropdownMenuItem>
                                                                <DropdownMenuSeparator />
                                                                <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(tag)}>
                                                                    {trans('Delete')}
                                                                </DropdownMenuItem>
                                                            </DropdownMenuContent>
                                                        </DropdownMenu>
                                                    ) : null}
                                                </td>
                                            </tr>
                                        ))}
                                        {!shown.length ? (
                                            <tr>
                                                <td colSpan={5} className="px-5 py-8 text-center text-(--ds-text-muted)">
                                                    {trans('No tags match.')}
                                                </td>
                                            </tr>
                                        ) : null}
                                    </tbody>
                                </table>
                            </div>
                        </>
                    )}

                    <p className="border-t border-(--ds-divider) px-5 py-3 text-[12.5px]/4.5 text-(--ds-text-muted)">
                        {trans('A name like team:infra is scoped: something has one team tag at most, so adding team:web takes its place.')}
                    </p>
                </Tile>
            </div>

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-md">
                    <form className="flex min-w-0 flex-col" onSubmit={save}>
                        <div className="flex flex-col gap-1 px-5 pt-5">
                            <DialogTitle className="text-base/6 font-semibold">{editing ? trans('Edit tag') : trans('New tag')}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                {editing && editing.machines + editing.projects > 0
                                    ? trans('Changes show on the :machines and :projects that have it.', {
                                          machines: count(editing.machines, '1 machine', ':count machines'),
                                          projects: count(editing.projects, '1 project', ':count projects'),
                                      })
                                    : trans('Add it to machines and projects from their pages or lists.')}
                            </DialogDescription>
                        </div>

                        <div className="flex flex-col gap-4 p-5">
                            <div className="flex flex-col gap-1.5">
                                <label htmlFor="tag-name" className={labelClass}>
                                    {trans('Name')}
                                </label>
                                <Input
                                    id="tag-name"
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                    maxLength={100}
                                    placeholder={trans('client-acme')}
                                    autoComplete="off"
                                    spellCheck="false"
                                    required
                                />
                                {typedScope ? <p className="text-[12px]/4 text-(--ds-text-muted)">{trans('Scoped: something can have one :scope tag at most.', { scope: typedScope })}</p> : null}
                                <InputError message={errors.name} />
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <span id="tag-color-label" className={labelClass}>
                                    {trans('Color')}
                                </span>
                                <div role="radiogroup" aria-labelledby="tag-color-label" className="flex flex-wrap gap-1.5">
                                    {colors.map((option) => (
                                        <button
                                            key={option}
                                            type="button"
                                            role="radio"
                                            aria-checked={color === option}
                                            aria-label={colorLabel(option as TagColor)}
                                            title={colorLabel(option as TagColor)}
                                            className={cn(
                                                'flex size-7 cursor-pointer items-center justify-center rounded-full border-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)',
                                                color === option ? 'border-(--ds-text)' : 'border-transparent hover:border-(--ds-border-hover)',
                                            )}
                                            onClick={() => setColor(option)}
                                        >
                                            <span className="flex size-5 items-center justify-center rounded-full text-white" style={{ background: tagColorVar(option) }}>
                                                {color === option ? <Check className="size-3" strokeWidth={3} /> : null}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                                <InputError message={errors.color} />
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <label htmlFor="tag-description" className={labelClass}>
                                    {trans('Description')} <span className="font-normal text-(--ds-text-faint)">{trans('(optional)')}</span>
                                </label>
                                <Input
                                    id="tag-description"
                                    value={description}
                                    onChange={(e) => setDescription(e.target.value)}
                                    maxLength={200}
                                    placeholder={trans('Servers we run for Acme')}
                                    autoComplete="off"
                                />
                                <InputError message={errors.description} />
                            </div>

                            <div className="flex items-center gap-2">
                                <span className="text-[12px]/4 text-(--ds-text-muted)">{trans('Preview')}</span>
                                <TagChip name={name.trim() || trans('client-acme')} color={color} />
                            </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                            <AppButton size="sm" variant="quiet" onClick={() => setOpen(false)}>
                                {trans('Cancel')}
                            </AppButton>
                            <SubmitButton label={editing ? trans('Save') : trans('Create tag')} busyLabel={trans('Saving…')} processing={saving} disabled={name.trim() === ''} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={merging !== null} onOpenChange={(value) => !value && setMerging(null)}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <form className="flex flex-col" onSubmit={merge}>
                        <div className="flex flex-col gap-1 p-5 pb-4">
                            <DialogTitle className="text-base/6 font-semibold">{trans('Merge :name into…', { name: merging?.name ?? '' })}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                {trans('Everything tagged :name gets the tag you pick instead, then :name is deleted.', { name: merging?.name ?? '' })}
                            </DialogDescription>
                        </div>
                        <div className="flex flex-col gap-1.5 px-5 pb-5">
                            <label htmlFor="tag-merge-into" className={labelClass}>
                                {trans('Merge into')}
                            </label>
                            <SelectMenu<number>
                                id="tag-merge-into"
                                value={mergeInto}
                                onValueChange={setMergeInto}
                                options={mergeOptions}
                                placeholder={trans('Pick a tag')}
                                className="ds-raised-button h-8 w-full text-[13px]"
                            />
                            {mergeTarget && merging && mergeTarget.scope && mergeTarget.scope !== merging.scope ? (
                                <p className="text-[12px]/4 text-(--ds-text-muted)">
                                    {trans('Where something already has a :scope tag, :name takes its place.', { scope: mergeTarget.scope, name: mergeTarget.name })}
                                </p>
                            ) : null}
                            <InputError message={mergeError} />
                        </div>
                        <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                            <AppButton size="sm" variant="quiet" onClick={() => setMerging(null)}>
                                {trans('Cancel')}
                            </AppButton>
                            <SubmitButton label={trans('Merge')} busyLabel={trans('Merging…')} processing={mergeBusy} disabled={mergeInto === null} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={removing !== null} onOpenChange={(value) => !value && setRemoving(null)}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-1 p-5">
                        <DialogTitle className="text-base/6 font-semibold">{trans('Delete :name?', { name: removing?.name ?? '' })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                            {trans('It comes off :machines and :projects. Policies and status pages that follow it stop following it.', {
                                machines: count(removing?.machines ?? 0, '1 machine', ':count machines'),
                                projects: count(removing?.projects ?? 0, '1 project', ':count projects'),
                            })}
                        </DialogDescription>
                    </div>
                    <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                        <AppButton size="sm" variant="quiet" onClick={() => setRemoving(null)}>
                            {trans('Cancel')}
                        </AppButton>
                        <form onSubmit={remove}>
                            <DangerButton label={trans('Delete')} busyLabel={trans('Deleting…')} processing={removeBusy} />
                        </form>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
