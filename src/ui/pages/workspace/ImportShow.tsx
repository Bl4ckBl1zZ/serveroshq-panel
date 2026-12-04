/** resources/js/pages/workspace/ImportShow.vue */
import { Fragment, useEffect, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import FilterPills from '@/ui/components/dash/FilterPills';
import SearchWell from '@/ui/components/dash/SearchWell';
import DokployReadAgainDialog from '@/ui/components/imports/DokployReadAgainDialog';
import type { ImportNote, ImportPreview, ImportRow, ImportSummary } from '@/ui/components/imports/types';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import importRoutes from '@/ui/routes/workspace/imports';
import projectRoutes from '@/ui/routes/workspace/projects';
import type { Workspace } from '@/ui/types';

type Filter = 'all' | ImportRow['state'];

const stateLook: Record<ImportRow['state'], { label: string; dot: string }> = {
    ready: { label: 'Ready', dot: 'bg-status-live' },
    input: { label: 'Needs something', dot: 'bg-status-pending' },
    skip: { label: 'Can’t import', dot: 'bg-status-down' },
};

const noteTone: Record<ImportNote['tone'], string> = {
    bad: 'text-status-down',
    input: 'text-status-pending',
    warn: 'text-fg-secondary',
    info: 'text-fg-muted',
};

const plural = (count: number, one: string, many: string): string => (count === 1 ? trans(one) : trans(many, { count: String(count) }));

/** Rows that need something start open, so what to do is in view. */
function openRows(preview: ImportPreview | null): Set<string> {
    return new Set((preview?.rows ?? []).filter((row) => row.state !== 'ready' && row.notes.length).map((row) => row.key));
}

export default function ImportShow({
    workspace,
    summary,
    preview,
    machines,
}: {
    workspace: Workspace;
    summary: ImportSummary;
    preview: ImportPreview | null;
    machines: { id: number; name: string }[];
}) {
    const projectsUrl = onWorkspace(projectRoutes.index(workspace.slug)).url;
    const retryUrl = onWorkspace(
        projectRoutes.index(workspace.slug, {
            query: { import: 'dokploy', ...(summary.machine ? { machine: summary.machine } : {}) },
        }),
    ).url;
    const importArgs = { workspace: workspace.slug, import: summary.id };

    // Reading runs in the background: look again until it's done. Each reload,
    // even a failed one, bumps `polls`, which runs this again.
    const [polls, setPolls] = useState(0);
    useEffect(() => {
        if (summary.status !== 'reading') return;
        const timer = setTimeout(() => router.reload({ only: ['summary', 'preview'], onFinish: () => setPolls((n) => n + 1) }), 2000);

        return () => clearTimeout(timer);
    }, [summary.status, polls]);

    const [filter, setFilter] = useState<Filter>('all');
    const [search, setSearch] = useState('');

    const pills = [
        { value: 'all' as Filter, label: trans('All'), count: preview?.rows.length ?? 0 },
        { value: 'ready' as Filter, label: trans('Ready'), count: preview?.counts.ready ?? 0 },
        { value: 'input' as Filter, label: trans('Needs something'), count: preview?.counts.input ?? 0 },
        { value: 'skip' as Filter, label: trans('Can’t import'), count: preview?.counts.skip ?? 0 },
    ];

    const term = search.trim().toLowerCase();
    const rows = (preview?.rows ?? []).filter(
        (row) =>
            (filter === 'all' || row.state === filter) &&
            (term === '' || [row.name, row.project, row.environment, row.target, ...row.domains].join(' ').toLowerCase().includes(term)),
    );

    const summaryLine = preview
        ? trans(':projects, :services, :databases and :domains', {
              projects: plural(preview.projects, '1 project', ':count projects'),
              services: plural(preview.rows.length, '1 service', ':count services'),
              databases: plural(preview.databases, '1 database', ':count databases'),
              domains: plural(preview.domains, '1 domain', ':count domains'),
          })
        : '';

    const [open, setOpen] = useState<Set<string>>(() => openRows(preview));
    useWatch(preview, (next) => setOpen(openRows(next)));

    function toggle(row: ImportRow): void {
        if (!row.notes.length) return;
        const next = new Set(open);
        if (next.has(row.key)) next.delete(row.key);
        else next.add(row.key);
        setOpen(next);
    }

    const machineOptions = [{ value: 0, label: trans('Choose a machine') }, ...machines.map((m) => ({ value: m.id, label: m.name }))];

    function moveTo(machine: number): void {
        router.patch(
            onWorkspace(importRoutes.update(importArgs)).url,
            { machine: machine || null },
            {
                preserveScroll: true,
                onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t change it.')),
            },
        );
    }

    const [readingAgain, setReadingAgain] = useState(false);
    const [discarding, setDiscarding] = useState(false);
    const [discardBusy, setDiscardBusy] = useState(false);

    function discard(): void {
        router.delete(onWorkspace(importRoutes.destroy(importArgs)).url, {
            onStart: () => setDiscardBusy(true),
            onFinish: () => setDiscardBusy(false),
        });
    }

    return (
        <>
            <Head title={trans('Import from Dokploy')} />

            <DashHeader
                crumbs={[{ label: trans('Projects'), href: projectsUrl }, { label: trans('Import from Dokploy') }]}
                actions={
                    <>
                        {summary.status !== 'reading' && !(summary.status === 'failed' && summary.errorField === 'url') ? (
                            <DashButton label={trans('Read again')} data-test="import-read-again" onClick={() => setReadingAgain(true)} />
                        ) : null}
                        <DashButton label={trans('Discard')} onClick={() => setDiscarding(true)} />
                    </>
                }
            />

            <div className="flex min-h-full flex-col">
                <div className="flex flex-col gap-1 border-b-[0.5px] border-edge-tabs px-5 py-4">
                    <p className="text-[13px]/5 text-fg-muted">
                        {summary.source === 'api' ? trans('Read from :address', { address: summary.label }) : trans('Read from the export :file', { file: summary.label })}
                        {summary.version ? <> · {trans('Dokploy :version', { version: summary.version })}</> : null}
                    </p>
                    {summary.status === 'ready' && preview ? (
                        <p className="text-[15px]/6 font-medium text-fg-primary" data-test="import-summary">
                            {summaryLine}
                        </p>
                    ) : null}
                    {summary.status === 'ready' && summary.error ? (
                        <p className="max-w-prose text-[13px]/5 text-status-down" data-test="import-read-error">
                            {trans('Reading it again didn’t work, so this is what it read before. :error', { error: summary.error })}
                        </p>
                    ) : null}
                </div>

                {summary.status === 'reading' ? (
                    <div className="flex flex-col gap-1 px-5 py-8" data-test="import-reading">
                        <p className="text-[15px]/6 font-medium text-fg-primary">{trans('Reading Dokploy…')}</p>
                        <p className="text-[13px]/5 text-fg-muted">
                            {summary.source === 'file'
                                ? trans('Opening an export takes a few seconds. This page updates when it’s done.')
                                : trans('ServerOS asks Dokploy for each project and service. This page updates when it’s done.')}
                        </p>
                    </div>
                ) : summary.status === 'failed' ? (
                    <div className="flex flex-col items-start gap-3 px-5 py-8" data-test="import-failed">
                        <div className="flex flex-col gap-1">
                            <p className="text-[15px]/6 font-medium text-fg-primary">{trans('ServerOS couldn’t read it')}</p>
                            <p className="max-w-prose text-[13px]/5 text-fg-secondary">{summary.error}</p>
                        </div>
                        <DashButton variant="primary" label={trans('Try again')} href={retryUrl} />
                    </div>
                ) : preview ? (
                    <>
                        <div className="flex flex-col gap-3 border-b-[0.5px] border-edge-tabs px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                            <p className="max-w-prose text-[13px]/5 text-fg-secondary">
                                {trans('This is what would move. Moving apps, their data and their domains comes next; for now nothing on your machines changes.')}
                            </p>
                            <label className="flex shrink-0 items-center gap-2">
                                <span className="text-[13px]/5 text-fg-muted">{trans('Move to')}</span>
                                <SelectMenu
                                    value={summary.machine ?? 0}
                                    className="ds-raised-button h-8 w-52 text-[13px]"
                                    options={machineOptions}
                                    aria-label={trans('Move to')}
                                    onValueChange={(value) => moveTo(Number(value))}
                                />
                            </label>
                        </div>

                        <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3 lg:flex-nowrap lg:py-0">
                            <SearchWell value={search} onValueChange={setSearch} placeholder={trans('Search services')} width={300} className="max-sm:w-full!" />
                            <div className="max-w-full overflow-x-auto">
                                <FilterPills value={filter} onValueChange={setFilter} label={trans('Show')} options={pills} />
                            </div>
                        </div>

                        <DashTable
                            className="border-t-[0.5px] border-edge-tabs"
                            head={
                                <>
                                    <DashTh icon="layers-fill" width={220} first>
                                        {trans('Service')}
                                    </DashTh>
                                    <DashTh icon="projects-fill" width={180}>
                                        {trans('Project')}
                                    </DashTh>
                                    <DashTh icon="branch-fill" width={220}>
                                        {trans('From')}
                                    </DashTh>
                                    <DashTh icon="package-fill" width={160}>
                                        {trans('Becomes')}
                                    </DashTh>
                                    <DashTh icon="globe-fill" width={180}>
                                        {trans('Domains')}
                                    </DashTh>
                                    <DashTh icon="list-checks" fill className="border-r-0!">
                                        {trans('Status')}
                                    </DashTh>
                                </>
                            }
                        >
                            {rows.map((row) => (
                                <Fragment key={row.key}>
                                    <DashTr
                                        clickable={row.notes.length > 0}
                                        data-state={row.state}
                                        aria-expanded={row.notes.length ? open.has(row.key) : undefined}
                                        onClick={() => toggle(row)}
                                    >
                                        <DashTd first>
                                            <span className="flex flex-col py-2">
                                                <span className="truncate text-[13px]/5 font-medium text-fg-primary">{row.name}</span>
                                                <span className="text-[12px]/4 text-fg-muted">{row.type}</span>
                                            </span>
                                        </DashTd>
                                        <DashTd>
                                            <span className="flex flex-col py-2">
                                                <span className="truncate text-[13px]/5">{row.project}</span>
                                                <span className="text-[12px]/4 text-fg-muted">{row.environment}</span>
                                            </span>
                                        </DashTd>
                                        <DashTd>
                                            {row.from ? (
                                                <span className="block max-w-[220px] truncate text-[12.5px]/5 text-fg-secondary" title={row.from}>
                                                    {row.from}
                                                </span>
                                            ) : (
                                                <span className="text-[12.5px]/5 text-fg-faint">{trans('None')}</span>
                                            )}
                                        </DashTd>
                                        <DashTd>
                                            <span className="font-ui-mono text-[12.5px]/5">{row.target}</span>
                                        </DashTd>
                                        <DashTd>
                                            <span className="flex flex-col py-2 text-[12.5px]/5">
                                                {row.domains.map((domain) => (
                                                    <span key={domain} className="truncate">
                                                        {domain}
                                                    </span>
                                                ))}
                                                {!row.domains.length ? <span className="text-fg-faint">{trans('None')}</span> : null}
                                            </span>
                                        </DashTd>
                                        <DashTd>
                                            <span className="flex items-center gap-2 text-[13px]/5 font-medium text-fg-primary">
                                                <span className={cn('size-1.5 shrink-0 rounded-full', stateLook[row.state].dot)} aria-hidden="true" />
                                                {trans(stateLook[row.state].label)}
                                                {row.notes.length ? <span className="font-normal text-fg-muted">· {plural(row.notes.length, '1 note', ':count notes')}</span> : null}
                                            </span>
                                        </DashTd>
                                    </DashTr>
                                    {open.has(row.key) ? (
                                        <tr data-notes={row.key}>
                                            <td colSpan={6} className="border-b-[0.5px] border-b-edge bg-surface-well px-5 py-3">
                                                <ul className="sticky left-5 flex w-[min(65ch,calc(100vw-2.5rem))] flex-col gap-1">
                                                    {row.notes.map((note, i) => (
                                                        <li key={i} className={cn('text-[12.5px]/5 text-pretty', noteTone[note.tone])}>
                                                            {note.text}
                                                        </li>
                                                    ))}
                                                </ul>
                                            </td>
                                        </tr>
                                    ) : null}
                                </Fragment>
                            ))}
                            {!rows.length ? (
                                <tr>
                                    <td colSpan={6} className="px-5 py-10 text-center text-[13px]/5 text-fg-muted">
                                        {trans('No services match.')}
                                    </td>
                                </tr>
                            ) : null}
                        </DashTable>

                        {preview.warnings.length ? (
                            <div className="flex flex-col gap-1.5 border-t-[0.5px] border-edge-tabs px-5 py-4" data-test="import-warnings">
                                <p className="text-[13px]/5 font-medium text-fg-primary">{trans('Also worth knowing')}</p>
                                <ul className="flex list-disc flex-col gap-1 pl-5">
                                    {preview.warnings.map((warning, i) => (
                                        <li key={i} className="max-w-prose text-[12.5px]/5 text-fg-secondary">
                                            {warning}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ) : null}
                    </>
                ) : null}
            </div>

            <DokployReadAgainDialog open={readingAgain} onOpenChange={setReadingAgain} workspaceSlug={workspace.slug} summary={summary} />

            <Dialog open={discarding} onOpenChange={setDiscarding}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-4 p-5">
                        <div className="flex flex-col gap-1">
                            <DialogTitle className="text-base/6 font-semibold">{trans('Discard this import?')}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                {trans('ServerOS forgets what it read from Dokploy. Dokploy and your apps stay as they are.')}
                            </DialogDescription>
                        </div>
                        <div className="flex justify-end gap-2">
                            <DashButton label={trans('Cancel')} onClick={() => setDiscarding(false)} />
                            <DashButton variant="danger" label={trans('Discard')} disabled={discardBusy} onClick={discard} />
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
