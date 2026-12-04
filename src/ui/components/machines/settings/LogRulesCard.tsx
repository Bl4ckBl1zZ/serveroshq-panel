/** resources/js/components/machines/settings/LogRulesCard.vue */
import { useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import FieldSelect from '@/ui/components/machines/settings/FieldSelect';
import type { FieldOption } from '@/ui/components/machines/settings/FieldSelect';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import collectedDataRoutes from '@/ui/routes/workspace/machines/collected-data';
import logSkipRoutes from '@/ui/routes/workspace/machines/log-skip';

export type LogSkipProps = {
    available: boolean;
    since: string;
    rules: {
        services: string[];
        patterns: { service: string | null; pattern: string }[];
    };
};

export type SkippedLogs = {
    rule: string;
    services: { service: string; lines: number }[];
}[];

type Props = {
    machineId: number;
    machineName: string;
    workspaceSlug: string;
    logSkip: LogSkipProps;
    skipped?: SkippedLogs;
    serviceNames: string[];
    canManage: boolean;
    onChanged?: () => void;
};

type Row = {
    key: string;
    kind: 'service' | 'pattern';
    title: string;
    scope: string;
    index: number;
};

type Choice = 'keep' | 'delete' | 'remove';

function compact(n: number): string {
    return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : n.toLocaleString();
}

export default function LogRulesCard({ machineId, machineName, workspaceSlug, logSkip, skipped, serviceNames, canManage, onChanged }: Props) {
    const args = {
        workspace: workspaceSlug,
        machine: machineId,
    };

    const rows: Row[] = [
        ...logSkip.rules.services.map((service, index) => ({
            key: `s:${service}`,
            kind: 'service' as const,
            title: service,
            scope: trans('Every line'),
            index,
        })),
        ...logSkip.rules.patterns.map((rule, index) => ({
            key: `p:${index}:${rule.service ?? ''}:${rule.pattern}`,
            kind: 'pattern' as const,
            title: rule.pattern,
            scope: rule.service ?? trans('Every service'),
            index,
        })),
    ];

    function storedFor(rule: string): { lines: number; services: string[] } | null {
        if (!skipped) return null;
        const match = skipped.find((entry) => entry.rule === rule);

        return {
            lines: (match?.services ?? []).reduce((sum, s) => sum + s.lines, 0),
            services: (match?.services ?? []).map((s) => s.service),
        };
    }

    function valueOf(row: Row): Choice {
        if (row.kind === 'pattern') return 'keep';
        const stored = storedFor(row.title);

        return stored === null || stored.lines > 0 ? 'keep' : 'delete';
    }

    function optionsFor(row: Row): FieldOption<Choice>[] {
        if (row.kind === 'pattern') {
            return [
                {
                    value: 'keep',
                    label: trans('Keep'),
                    hint: trans('Lines it already sent stay in ServerOS'),
                },
                {
                    value: 'delete',
                    label: trans('Delete'),
                    hint: trans('Lines matching a pattern can’t be picked out of what ServerOS has. Clear the machine’s logs to remove them.'),
                    disabled: true,
                },
                {
                    value: 'remove',
                    label: trans('Remove'),
                    hint: trans('Send these lines again'),
                    separated: true,
                    danger: true,
                },
            ];
        }
        const stored = storedFor(row.title);
        const count = stored ? compact(stored.lines) : null;

        return [
            {
                value: 'keep',
                label: trans('Keep'),
                hint:
                    stored === null
                        ? trans('Lines it already sent stay in ServerOS')
                        : stored.lines
                          ? trans('Keep the :count lines it already sent', {
                                count: String(count),
                            })
                          : trans('ServerOS has none of its lines'),
            },
            {
                value: 'delete',
                label: trans('Delete'),
                hint:
                    stored && stored.lines
                        ? trans('Delete the :count lines it already sent', {
                              count: String(count),
                          })
                        : trans('Nothing to delete'),
                disabled: !stored || stored.lines === 0,
            },
            {
                value: 'remove',
                label: trans('Remove'),
                hint: trans('Send its logs again'),
                separated: true,
                danger: true,
            },
        ];
    }

    const [busy, setBusy] = useState(false);
    const busyNow = useRef(false);
    const [error, setError] = useState<string | null>(null);

    function put(services: string[], patterns: { service: string | null; pattern: string }[], done?: () => void): void {
        if (busyNow.current) return;
        router.put(
            onWorkspace(logSkipRoutes.update(args)).url,
            {
                services,
                patterns: patterns.map((rule) => ({
                    service: rule.service ?? '',
                    pattern: rule.pattern,
                })),
            },
            {
                preserveScroll: true,
                preserveState: true,
                onStart: () => {
                    busyNow.current = true;
                    setBusy(true);
                    setError(null);
                },
                onFinish: () => {
                    busyNow.current = false;
                    setBusy(false);
                },
                onError: (bag) =>
                    setError((Object.entries(bag) as [string, string][]).find(([key]) => key === 'services' || key.startsWith('patterns'))?.[1] ?? trans('That didn’t save. Try again.')),
                onSuccess: () => {
                    done?.();
                    onChanged?.();
                },
            },
        );
    }

    const [pending, setPending] = useState<{ row: Row; lines: number; services: string[] } | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [deleteError, setDeleteError] = useState<string | null>(null);

    function choose(row: Row, choice: Choice): void {
        if (choice === 'remove') {
            const services = [...logSkip.rules.services];
            const patterns = [...logSkip.rules.patterns];
            if (row.kind === 'service') services.splice(row.index, 1);
            else patterns.splice(row.index, 1);
            put(services, patterns);

            return;
        }
        if (choice === 'delete' && row.kind === 'service') {
            const stored = storedFor(row.title);
            if (!stored || stored.lines === 0) return;
            setDeleteError(null);
            setPending({ row, ...stored });
        }
    }

    function deleteStored(): void {
        const target = pending;
        if (!target || deleting) return;
        router.post(
            onWorkspace(collectedDataRoutes.skipped(args)).url,
            { services: target.services },
            {
                preserveScroll: true,
                preserveState: true,
                onStart: () => setDeleting(true),
                onFinish: () => setDeleting(false),
                onError: (bag) => setDeleteError(bag.services ?? trans('That didn’t delete. Try again.')),
                onSuccess: () => {
                    setPending(null);
                    onChanged?.();
                },
            },
        );
    }

    const [adding, setAdding] = useState(false);
    const [draft, setDraft] = useState({ service: '', pattern: '' });
    const patternInput = useRef<HTMLInputElement>(null);

    function startAdding(): void {
        setAdding(true);
        setError(null);
        setDraft({ service: '', pattern: '' });
        // Vue: nextTick(() => patternInput.focus()).
        setTimeout(() => patternInput.current?.focus(), 0);
    }

    function add(): void {
        const service = draft.service.trim();
        const pattern = draft.pattern;
        if (service === '' && pattern.trim() === '') {
            setAdding(false);

            return;
        }
        const services = [...logSkip.rules.services];
        const patterns = [...logSkip.rules.patterns];
        if (pattern.trim() === '') services.push(service);
        else patterns.push({ service: service || null, pattern });
        put(services, patterns, () => setAdding(false));
    }

    const editable = canManage && logSkip.available;

    return (
        <>
            <DashTray panelClass="gap-1 px-[18px] pt-3 pb-1" icon="file-fill" title={trans('Logs that stay on :name', { name: machineName })}>
                {!logSkip.available ? (
                    <SettingsRow
                        label={trans('Needs a newer daemon')}
                        hint={trans('Needs daemon :version or newer. It updates itself, or run “sudo serverosd update” on the server.', { version: logSkip.since })}
                    />
                ) : rows.length === 0 && !adding ? (
                    <SettingsRow label={trans('Nothing stays yet')} hint={trans('Lines and services you add here never leave the machine, so ServerOS doesn’t store, show or tail them.')} />
                ) : null}

                {rows.map((row) => (
                    <SettingsRow key={row.key} label={row.title} hint={row.scope} mono>
                        <FieldSelect
                            value={valueOf(row)}
                            options={optionsFor(row)}
                            label={trans('Lines :name already sent', { name: row.title })}
                            width={120}
                            disabled={!editable || busy}
                            onValueChange={(choice) => choose(row, choice)}
                        />
                    </SettingsRow>
                ))}

                {adding ? (
                    <SettingsRow
                        error={error}
                        labelSlot={
                            <>
                                <form
                                    className="flex flex-wrap items-center gap-2"
                                    onSubmit={(event) => {
                                        event.preventDefault();
                                        add();
                                    }}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Escape') {
                                            event.preventDefault();
                                            setAdding(false);
                                        }
                                    }}
                                >
                                    <div className="dash-field min-w-48 flex-1 font-ui-mono text-[12px]/4">
                                        <input
                                            ref={patternInput}
                                            value={draft.pattern}
                                            onChange={(event) => setDraft({ ...draft, pattern: event.target.value })}
                                            spellCheck={false}
                                            autoComplete="off"
                                            maxLength={300}
                                            placeholder={draft.service.trim() === '' ? 'password=\\S+' : trans('Every line')}
                                            aria-label={trans('Pattern')}
                                        />
                                    </div>
                                    <div className="dash-field w-40 text-[13px]/5">
                                        <input
                                            value={draft.service}
                                            onChange={(event) => setDraft({ ...draft, service: event.target.value })}
                                            list="log-rule-services"
                                            spellCheck={false}
                                            autoComplete="off"
                                            maxLength={300}
                                            placeholder={trans('Every service')}
                                            aria-label={trans('Service')}
                                        />
                                        <datalist id="log-rule-services">
                                            {serviceNames.map((name) => (
                                                <option key={name} value={name} />
                                            ))}
                                        </datalist>
                                    </div>
                                    <DashButton type="submit" size="sm" label={trans('Add')} loading={busy} />
                                    <DashButton size="sm" label={trans('Cancel')} disabled={busy} onClick={() => setAdding(false)} />
                                </form>
                                <p className="pt-1.5 text-[12px]/4 text-fg-muted">
                                    {trans('A regular expression, or leave it empty to keep every line of the service. Use * in the service for any characters.')}
                                </p>
                            </>
                        }
                    />
                ) : editable ? (
                    <div className="flex min-h-[52px] items-center py-2.5">
                        <button
                            type="button"
                            className="flex h-8 cursor-pointer items-center gap-2 rounded-md text-[13px]/5 tracking-[-0.005em] text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                            onClick={startAdding}
                        >
                            <FilledIcon name="plus-fill" size={12} className="text-fg-muted" />
                            {trans('Add pattern')}
                        </button>
                    </div>
                ) : null}
                {error && !adding ? (
                    <p className="pb-2.5 text-[12px]/4 text-status-down" role="alert">
                        {error}
                    </p>
                ) : null}
            </DashTray>

            <Dialog
                open={pending !== null}
                onOpenChange={(open) => {
                    if (!open) setPending(null);
                }}
            >
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>
                            {trans('Delete the :count lines :name already sent?', {
                                count: compact(pending?.lines ?? 0),
                                name: pending?.row.title ?? '',
                            })}
                        </DialogTitle>
                        <DialogDescription>{trans('They’re gone from ServerOS for good. New lines from it already stay on :machine.', { machine: machineName })}</DialogDescription>
                    </DialogHeader>
                    {pending && pending.services.length > 1 ? <p className="font-ui-mono text-[12px]/4 break-words text-fg-muted">{pending.services.join(', ')}</p> : null}
                    {deleteError ? (
                        <p className="text-[13px]/5 text-status-down" role="alert">
                            {deleteError}
                        </p>
                    ) : null}
                    <div className="flex justify-end gap-2">
                        <DashButton label={trans('Keep them')} disabled={deleting} onClick={() => setPending(null)} />
                        <DashButton variant="danger" label={trans('Delete them')} loading={deleting} onClick={deleteStored} />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
