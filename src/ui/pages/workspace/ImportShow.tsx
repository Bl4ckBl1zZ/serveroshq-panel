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
import ReadAgainDialog from '@/ui/components/imports/ReadAgainDialog';
import type { ImportData, ImportMove, ImportNote, ImportPreview, ImportRow, ImportSummary } from '@/ui/components/imports/types';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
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

const moveLook: Record<ImportMove['state'], { label: string; dot: string }> = {
    deploying: { label: 'Moving', dot: 'bg-status-deploying' },
    done: { label: 'Moved', dot: 'bg-status-live' },
    failed: { label: 'Couldn’t move', dot: 'bg-status-down' },
};

const dataLook: Record<ImportData['state'], { label: string; tone: string }> = {
    adopting: { label: 'Copying data', tone: 'text-fg-muted' },
    copying: { label: 'Copying data', tone: 'text-fg-muted' },
    copied: { label: 'Data copied', tone: 'text-status-live' },
    failed: { label: 'Data didn’t copy', tone: 'text-status-down' },
    skipped: { label: 'Not copied', tone: 'text-fg-muted' },
};

// Databases that have moved, whose data Copy data copies.
const DATABASE_KINDS = ['postgres', 'mysql', 'mariadb', 'mongo', 'redis', 'valkey', 'keydb', 'dragonfly', 'clickhouse'];

const plural = (count: number, one: string, many: string): string => (count === 1 ? trans(one) : trans(many, { count: String(count) }));

/** Rows that need something (a move that failed or has something to say, or data that didn't copy, included), which open as they come to need it. */
function needyRows(preview: ImportPreview | null, moves: Record<string, ImportMove>): string[] {
    return (preview?.rows ?? [])
        .filter((row) => (row.state !== 'ready' && row.notes.length) || Boolean(moves[row.key]?.error) || moves[row.key]?.data?.state === 'failed')
        .map((row) => row.key);
}

export default function ImportShow({
    workspace,
    summary,
    preview,
    moves: givenMoves,
    machines,
    canCopyData = false,
}: {
    workspace: Workspace;
    summary: ImportSummary;
    preview: ImportPreview | null;
    moves?: Record<string, ImportMove>;
    machines: { id: number; name: string }[];
    // Copy data is switched on here.
    canCopyData?: boolean;
}) {
    const platform = summary.platform === 'coolify' ? 'Coolify' : 'Dokploy';
    const projectsUrl = onWorkspace(projectRoutes.index(workspace.slug)).url;
    const retryUrl = onWorkspace(
        projectRoutes.index(workspace.slug, {
            query: { import: summary.platform, ...(summary.machine ? { machine: summary.machine } : {}) },
        }),
    ).url;
    const importArgs = { workspace: workspace.slug, import: summary.id };

    const moves = givenMoves ?? {};
    // A move queued or running (before any service is deploying, or between
    // runs), a service still deploying, or a database's data being copied.
    const moving = summary.moving || Object.values(moves).some((move) => move.state === 'deploying' || ['adopting', 'copying'].includes(move.data?.state ?? ''));
    const movedDatabases = (preview?.rows ?? []).filter((row) => DATABASE_KINDS.includes(row.kind) && moves[row.key]?.state === 'done').length;
    // What Move would start: ready services not moving or moved already.
    const movable = (preview?.rows ?? []).filter((row) => row.state === 'ready' && !['deploying', 'done'].includes(moves[row.key]?.state ?? '')).length;
    const moved = Object.keys(moves).length > 0;

    // Reading and moving run in the background: look again until they're done.
    // Each reload, even a failed one, bumps `polls`, which runs this again.
    const [polls, setPolls] = useState(0);
    useEffect(() => {
        if (summary.status !== 'reading' && !moving) return;
        const timer = setTimeout(() => router.reload({ only: ['summary', 'preview', 'moves'], onFinish: () => setPolls((n) => n + 1) }), 2500);

        return () => clearTimeout(timer);
    }, [summary.status, moving, polls]);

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

    // Rows that need something open as they come to need it (a move that failed
    // or has something to say included), so what to do is in view; rows opened
    // or closed by hand stay so.
    const needy = needyRows(preview, moves);
    const needyKey = needy.join('\n');
    // Rows that have opened once, by themselves or by hand: never opened again by themselves.
    const [attended, setAttended] = useState<Set<string>>(() => new Set(needy));
    const [open, setOpen] = useState<Set<string>>(() => new Set(needy));
    const [seenNeedy, setSeenNeedy] = useState(needyKey);
    if (seenNeedy !== needyKey) {
        // Adjusted while rendering, as React suggests for state that follows props.
        setSeenNeedy(needyKey);
        const fresh = needy.filter((key) => !attended.has(key));
        if (fresh.length) {
            setAttended(new Set([...attended, ...fresh]));
            setOpen(new Set([...open, ...fresh]));
        }
    }
    const hasNotes = (row: ImportRow): boolean => row.notes.length > 0 || Boolean(moves[row.key]?.error) || Boolean(moves[row.key]?.data?.note);

    function toggle(row: ImportRow): void {
        if (!hasNotes(row)) return;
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

    const [confirmingCopy, setConfirmingCopy] = useState(false);
    const [copyBusy, setCopyBusy] = useState(false);

    function copyData(): void {
        router.post(
            onWorkspace(importRoutes.data(importArgs)).url,
            {},
            {
                preserveScroll: true,
                onStart: () => setCopyBusy(true),
                onSuccess: () => {
                    setConfirmingCopy(false);
                    toast.success(trans('Copying started.'));
                    setTimeout(() => router.reload({ only: ['moves'], onFinish: () => setPolls((n) => n + 1) }), 1500);
                },
                onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t start copying.')),
                onFinish: () => setCopyBusy(false),
            },
        );
    }

    const [confirmingMove, setConfirmingMove] = useState(false);
    const [moveBusy, setMoveBusy] = useState(false);
    const machineName = machines.find((m) => m.id === summary.machine)?.name ?? '';

    function move(): void {
        router.post(
            onWorkspace(importRoutes.move(importArgs)).url,
            {},
            {
                preserveScroll: true,
                onStart: () => setMoveBusy(true),
                // The page comes back saying it's moving, and looks again until it's over.
                onSuccess: () => {
                    setConfirmingMove(false);
                    toast.success(trans('Moving started.'));
                },
                onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t start moving.')),
                onFinish: () => setMoveBusy(false),
            },
        );
    }

    const [readingAgain, setReadingAgain] = useState(false);
    const [discarding, setDiscarding] = useState(false);
    const [discardBusy, setDiscardBusy] = useState(false);

    function discard(): void {
        router.delete(onWorkspace(importRoutes.destroy(importArgs)).url, {
            onStart: () => setDiscardBusy(true),
            // Refused while a copy holds one of the platform's containers: it says so.
            onError: (errors) => {
                setDiscarding(false);
                toast.error(Object.values(errors)[0] ?? trans('Couldn’t discard it.'));
            },
            onFinish: () => setDiscardBusy(false),
        });
    }

    return (
        <>
            <Head title={trans('Import from :platform', { platform })} />

            <DashHeader
                crumbs={[{ label: trans('Projects'), href: projectsUrl }, { label: trans('Import from :platform', { platform }) }]}
                actions={
                    <>
                        {summary.status !== 'reading' && !(summary.status === 'failed' && summary.errorField === 'url') ? (
                            <DashButton label={trans('Read again')} className="max-sm:hidden" data-test="import-read-again" onClick={() => setReadingAgain(true)} />
                        ) : null}
                        <DashButton label={trans('Discard')} onClick={() => setDiscarding(true)} />
                    </>
                }
            />

            <div className="flex min-h-full flex-col">
                <div className="flex flex-col gap-1 border-b-[0.5px] border-edge-tabs px-5 py-4">
                    <p className="text-[13px]/5 text-fg-muted">
                        {summary.source === 'api' ? trans('Read from :address', { address: summary.label }) : trans('Read from the export :file', { file: summary.label })}
                        {summary.version ? <> · {trans(':platform :version', { platform, version: summary.version })}</> : null}
                        {/* On a phone the header has room for Discard only. */}
                        {summary.status !== 'reading' && !(summary.status === 'failed' && summary.errorField === 'url') ? (
                            <>
                                <span className="sm:hidden"> · </span>
                                <button
                                    type="button"
                                    className="font-medium text-fg-primary underline underline-offset-2 sm:hidden"
                                    data-test="import-read-again-phone"
                                    onClick={() => setReadingAgain(true)}
                                >
                                    {trans('Read again')}
                                </button>
                            </>
                        ) : null}
                    </p>
                    {summary.status === 'ready' && preview ? (
                        <p className="text-[15px]/6 font-medium text-fg-primary" data-test="import-summary">
                            {summaryLine}
                        </p>
                    ) : null}
                    {summary.status === 'ready' && summary.error && summary.errorField === 'move' ? (
                        <p className="max-w-prose text-[13px]/5 text-status-down" data-test="import-move-error">
                            {trans('Moving stopped. :error', { error: summary.error })}
                        </p>
                    ) : summary.status === 'ready' && summary.error ? (
                        <p className="max-w-prose text-[13px]/5 text-status-down" data-test="import-read-error">
                            {trans('Reading it again didn’t work, so this is what it read before. :error', { error: summary.error })}
                        </p>
                    ) : null}
                </div>

                {summary.status === 'reading' ? (
                    <div className="flex flex-col gap-1 px-5 py-8" data-test="import-reading">
                        <p className="text-[15px]/6 font-medium text-fg-primary">{trans('Reading :platform…', { platform })}</p>
                        <p className="text-[13px]/5 text-fg-muted">
                            {summary.source === 'file'
                                ? trans('Opening an export takes a few seconds. This page updates when it’s done.')
                                : trans('ServerOS asks :platform for each project and service. This page updates when it’s done.', { platform })}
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
                ) : summary.cleared ? (
                    <div className="flex flex-col items-start gap-3 px-5 py-8" data-test="import-cleared">
                        <p className="max-w-prose text-[13px]/5 text-fg-secondary">
                            {trans('What it read was cleared after :days days, since it holds every app’s secrets. Read it again, then move the rest.', { days: '30' })}
                        </p>
                        <DashButton variant="primary" label={trans('Read again')} onClick={() => setReadingAgain(true)} />
                    </div>
                ) : preview ? (
                    <>
                        <div className="flex flex-col gap-3 border-b-[0.5px] border-edge-tabs px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                            <p className="max-w-prose text-[13px]/5 text-fg-secondary">
                                {canCopyData
                                    ? trans(
                                          'Move puts each ready service on the machine next to :platform, without its domains, so :platform keeps serving. Databases start empty: Copy data brings their data over.',
                                          { platform },
                                      )
                                    : trans(
                                          'Move puts each ready service on the machine next to :platform, without its domains, so :platform keeps serving. Databases start empty: their data moves in a later step.',
                                          { platform },
                                      )}
                            </p>
                            <div className="flex shrink-0 flex-wrap items-center gap-2">
                                <label className="flex shrink-0 items-center gap-2">
                                    <span className="text-[13px]/5 text-fg-muted">{trans('Move to')}</span>
                                    <SelectMenu
                                        value={summary.machine ?? 0}
                                        className="ds-raised-button h-8 w-52 text-[13px]"
                                        options={machineOptions}
                                        aria-label={trans('Move to')}
                                        disabled={moved}
                                        onValueChange={(value) => moveTo(Number(value))}
                                    />
                                </label>
                                {summary.status === 'ready' && (movable > 0 || !moved) ? (
                                    <DashButton
                                        variant="primary"
                                        icon="upload-fill"
                                        label={movable === 1 ? trans('Move 1 service') : trans('Move :count services', { count: String(movable) })}
                                        disabled={!movable || !summary.machine || summary.moving}
                                        data-test="move-import"
                                        onClick={() => setConfirmingMove(true)}
                                    />
                                ) : null}
                                {canCopyData && movedDatabases > 0 ? (
                                    <DashButton icon="database-fill" label={trans('Copy data')} disabled={moving} data-test="copy-data" onClick={() => setConfirmingCopy(true)} />
                                ) : null}
                            </div>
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
                                    <DashTh icon="projects-fill" width={150}>
                                        {trans('Project')}
                                    </DashTh>
                                    <DashTh icon="branch-fill" width={190}>
                                        {trans('From')}
                                    </DashTh>
                                    <DashTh icon="package-fill" width={160}>
                                        {trans('Becomes')}
                                    </DashTh>
                                    <DashTh icon="globe-fill" width={170}>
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
                                        clickable={hasNotes(row)}
                                        data-state={row.state}
                                        aria-expanded={hasNotes(row) ? open.has(row.key) : undefined}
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
                                                <span className="block max-w-[170px] truncate text-[12.5px]/5 text-fg-secondary" title={row.from}>
                                                    {row.from}
                                                </span>
                                            ) : (
                                                <span className="text-[12.5px]/5 text-fg-faint">{trans('None')}</span>
                                            )}
                                        </DashTd>
                                        <DashTd>
                                            <span className="font-ui-mono text-[12.5px]/5">{moves[row.key]?.service ?? row.target}</span>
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
                                                <span
                                                    className={cn('size-1.5 shrink-0 rounded-full', moves[row.key] ? moveLook[moves[row.key].state].dot : stateLook[row.state].dot)}
                                                    aria-hidden="true"
                                                />
                                                {trans(moves[row.key] ? moveLook[moves[row.key].state].label : stateLook[row.state].label)}
                                                {row.notes.length ? <span className="font-normal text-fg-muted">· {plural(row.notes.length, '1 note', ':count notes')}</span> : null}
                                                {moves[row.key]?.data ? (
                                                    <span className={cn('font-normal', dataLook[moves[row.key].data!.state].tone)} data-test="data-state">
                                                        · {trans(dataLook[moves[row.key].data!.state].label)}
                                                    </span>
                                                ) : null}
                                            </span>
                                        </DashTd>
                                    </DashTr>
                                    {open.has(row.key) ? (
                                        <tr data-notes={row.key}>
                                            <td colSpan={6} className="border-b-[0.5px] border-b-edge bg-surface-well px-5 py-3">
                                                <ul className="sticky left-5 flex w-[min(65ch,calc(100vw-2.5rem))] flex-col gap-1">
                                                    {moves[row.key]?.error ? (
                                                        <li
                                                            className={cn('text-[12.5px]/5 text-pretty', moves[row.key].state === 'failed' ? 'text-status-down' : 'text-status-pending')}
                                                            data-test="move-error"
                                                        >
                                                            {moves[row.key].error}
                                                        </li>
                                                    ) : null}
                                                    {moves[row.key]?.data?.note ? (
                                                        <li className={cn('text-[12.5px]/5 text-pretty whitespace-pre-line', dataLook[moves[row.key].data!.state].tone)}>
                                                            {moves[row.key].data!.note}
                                                        </li>
                                                    ) : null}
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

            {canCopyData ? (
                <Dialog open={confirmingCopy} onOpenChange={setConfirmingCopy}>
                    <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                        <div className="flex flex-col gap-4 p-5">
                            <div className="flex flex-col gap-1">
                                <DialogTitle className="text-base/6 font-semibold">{trans('Copy the databases’ data?')}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                    {trans(
                                        'Each moved database’s copy on ServerOS is emptied and filled with :platform’s data. Anything written to those copies on ServerOS is lost. A database whose apps have a domain on ServerOS is skipped. The rows are then checked against the dump, as it was when it was taken, not against :platform’s live database: :platform keeps taking writes, so copy again right before switching domains.',
                                        { platform },
                                    )}
                                </DialogDescription>
                            </div>
                            <div className="flex justify-end gap-2">
                                <DashButton label={trans('Cancel')} onClick={() => setConfirmingCopy(false)} />
                                <DashButton variant="danger" label={trans('Replace their data')} disabled={copyBusy} data-test="confirm-copy" onClick={copyData} />
                            </div>
                        </div>
                    </DialogContent>
                </Dialog>
            ) : null}

            <Dialog open={confirmingMove} onOpenChange={setConfirmingMove}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-4 p-5">
                        <div className="flex flex-col gap-1">
                            <DialogTitle className="text-base/6 font-semibold">{trans('Move to :machine?', { machine: machineName })}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                {canCopyData
                                    ? trans(
                                          'ServerOS makes the projects and deploys each ready service next to :platform, with its env but not its domains. :platform keeps serving, and nothing in :platform changes. Databases start empty: copy their data once they’ve moved.',
                                          { platform },
                                      )
                                    : trans(
                                          'ServerOS makes the projects and deploys each ready service next to :platform, with its env but not its domains. :platform keeps serving, and nothing in :platform changes. Databases start empty: their data moves in a later step.',
                                          { platform },
                                      )}
                            </DialogDescription>
                        </div>
                        <div className="flex justify-end gap-2">
                            <DashButton label={trans('Cancel')} onClick={() => setConfirmingMove(false)} />
                            <DashButton variant="primary" label={trans('Move')} disabled={moveBusy} data-test="confirm-move" onClick={move} />
                        </div>
                    </div>
                </DialogContent>
            </Dialog>

            <ReadAgainDialog open={readingAgain} onOpenChange={setReadingAgain} workspaceSlug={workspace.slug} summary={summary} />

            <Dialog open={discarding} onOpenChange={setDiscarding}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-4 p-5">
                        <div className="flex flex-col gap-1">
                            <DialogTitle className="text-base/6 font-semibold">{trans('Discard this import?')}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                {trans('ServerOS forgets what it read from :platform. :platform and your apps stay as they are.', { platform })}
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
