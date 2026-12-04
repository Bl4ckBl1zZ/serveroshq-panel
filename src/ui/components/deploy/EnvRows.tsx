/** resources/js/components/deploy/EnvRows.vue */
import { X } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ClipboardEvent } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { NAME_PATTERN, envRow, parseEnv } from './envFile';
import type { EnvRow } from './envFile';
import TrimmedInput from './TrimmedInput';

const placeholder = 'DATABASE_URL=postgres://…\nexport API_KEY="…"';

const field =
    'h-[30px] w-full min-w-0 rounded-[6px] border-[0.5px] border-edge-field bg-surface-field px-2 font-ui-mono text-[12px]/5 text-fg-primary shadow-(--dash-shadow-field) outline-none placeholder:text-fg-faint focus:border-edge-checkbox-hover';

/** Adds settings, replacing the value of one already there by name. */
function merged(rows: EnvRow[], found: { name: string; value: string }[]): EnvRow[] {
    const next = rows.filter((row) => row.name.trim() !== '');
    for (const { name, value } of found) {
        const index = next.findIndex((row) => row.name === name);
        if (index !== -1) next[index] = { ...next[index], value };
        else next.push(envRow(name, value));
    }

    return next;
}

export default function EnvRows({
    value: rows,
    onValueChange,
    flags = true,
    compose = false,
    error = null,
}: {
    value: EnvRow[];
    onValueChange: (rows: EnvRow[]) => void;
    /** Whether each setting can be kept to the build or the running app. */
    flags?: boolean;
    /** Settings fill in ${NAME} in a Compose file. */
    compose?: boolean;
    error?: string | null;
}) {
    const [pasting, setPasting] = useState(false);
    const [pasteText, setPasteText] = useState('');
    const [pasteError, setPasteError] = useState<string | null>(null);
    const pasteBox = useRef<HTMLTextAreaElement | null>(null);
    const list = useRef<HTMLUListElement | null>(null);

    function openPaste(): void {
        setPasting(true);
        setPasteError(null);
        requestAnimationFrame(() => pasteBox.current?.focus());
    }

    function addPasted(): void {
        const parsed = parseEnv(pasteText);
        if (parsed.error) {
            setPasteError(
                parsed.error.name
                    ? trans('The value of :name on line :line opens a quote that never closes.', {
                          name: parsed.error.name,
                          line: String(parsed.error.line),
                      })
                    : trans('Line :line should look like NAME=value.', {
                          line: String(parsed.error.line),
                      }),
            );

            return;
        }
        if (parsed.variables.length === 0) {
            setPasteError(trans('Nothing to add. Paste lines like NAME=value.'));

            return;
        }
        onValueChange(merged(rows, parsed.variables));
        setPasteText('');
        setPasteError(null);
        setPasting(false);
    }

    function addRow(): void {
        onValueChange([...rows, envRow()]);
        requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>('li:last-child input')?.focus());
    }

    function remove(id: number): void {
        onValueChange(rows.filter((row) => row.id !== id));
    }

    function update(id: number, change: Partial<EnvRow>): void {
        onValueChange(rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
    }

    // Pasting a whole .env into a name field adds every setting in it.
    function onNamePaste(event: ClipboardEvent<HTMLInputElement>, row: EnvRow): void {
        const text = event.clipboardData?.getData('text') ?? '';
        if (!text.includes('=')) return;
        const parsed = parseEnv(text);
        if (parsed.error || parsed.variables.length === 0) return;
        event.preventDefault();
        const base = row.name.trim() === '' && row.value === '' ? rows.filter((r) => r.id !== row.id) : rows;
        onValueChange(merged(base, parsed.variables));
    }

    function setFlag(row: EnvRow, which: 'build' | 'runtime', on: boolean): void {
        const next = { ...row, [which]: on };
        // A setting is always somewhere: turning off the one left turns the other on.
        if (!next.build && !next.runtime) {
            next[which === 'build' ? 'runtime' : 'build'] = true;
        }
        update(row.id, next);
    }

    const badNames = new Set(rows.filter((row) => row.name.trim() !== '' && !NAME_PATTERN.test(row.name.trim())).map((row) => row.id));

    const empties = rows.filter((row) => row.name.trim() !== '' && row.value === '').length;

    return (
        <div className="flex flex-col gap-2">
            {rows.length ? (
                <div className="overflow-clip rounded-[8px] border-[0.5px] border-[#e2e2e2] dark:border-[#2a2a2a]">
                    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-2 border-b-[0.5px] border-[#ececec] bg-[#fafafa] px-2.5 py-1.5 text-[11.5px]/4 font-medium text-fg-muted dark:border-[#262626] dark:bg-[#1a1a1a]">
                        <span>{trans('Name')}</span>
                        <span>{trans('Value')}</span>
                        <span className="flex items-center gap-0">
                            {flags ? (
                                <>
                                    <span className="w-[52px] text-center" title={trans('Available while it builds')}>
                                        {trans('Build')}
                                    </span>
                                    <span className="w-[52px] text-center" title={trans('Available to the running app')}>
                                        {trans('Runtime')}
                                    </span>
                                </>
                            ) : null}
                            <span className="w-7" />
                        </span>
                    </div>
                    <ul ref={list} className="max-h-[344px] overflow-y-auto">
                        {rows.map((row) => (
                            <li
                                key={row.id}
                                className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-start gap-2 border-b-[0.5px] border-[#ececec] px-2.5 py-1.5 last:border-b-0 dark:border-[#262626]"
                            >
                                <TrimmedInput
                                    value={row.name}
                                    onValueChange={(value) => update(row.id, { name: value })}
                                    className={cn(field, badNames.has(row.id) && 'border-status-down! text-status-down')}
                                    aria-label={trans('Name')}
                                    aria-invalid={badNames.has(row.id) || undefined}
                                    placeholder="NAME"
                                    autoComplete="off"
                                    spellCheck="false"
                                    onPaste={(e) => onNamePaste(e, row)}
                                />
                                {row.value.includes('\n') ? (
                                    <textarea
                                        value={row.value}
                                        onChange={(e) => update(row.id, { value: e.target.value })}
                                        className={cn(field, 'h-auto! py-1')}
                                        rows={3}
                                        aria-label={trans('Value of :name', { name: row.name })}
                                        spellCheck="false"
                                    />
                                ) : (
                                    <input
                                        value={row.value}
                                        onChange={(e) => update(row.id, { value: e.target.value })}
                                        className={field}
                                        aria-label={trans('Value of :name', { name: row.name })}
                                        autoComplete="off"
                                        spellCheck="false"
                                    />
                                )}
                                <span className="flex h-[30px] items-center">
                                    {flags ? (
                                        <>
                                            <span className="flex w-[52px] justify-center">
                                                <DashCheckbox
                                                    value={row.build}
                                                    label={trans(':name while it builds', {
                                                        name: row.name || trans('Setting'),
                                                    })}
                                                    onValueChange={(on) => setFlag(row, 'build', on)}
                                                />
                                            </span>
                                            <span className="flex w-[52px] justify-center">
                                                <DashCheckbox
                                                    value={row.runtime}
                                                    label={trans(':name for the running app', {
                                                        name: row.name || trans('Setting'),
                                                    })}
                                                    onValueChange={(on) => setFlag(row, 'runtime', on)}
                                                />
                                            </span>
                                        </>
                                    ) : null}
                                    <button
                                        type="button"
                                        className="flex size-7 cursor-pointer items-center justify-center rounded-[6px] text-fg-muted hover:bg-black/5 hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) dark:hover:bg-white/5"
                                        aria-label={trans('Remove :name', {
                                            name: row.name || trans('this setting'),
                                        })}
                                        onClick={() => remove(row.id)}
                                    >
                                        <X className="size-3.5" strokeWidth={1.75} />
                                    </button>
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : !pasting ? (
                <p className="text-[12.5px]/4 tracking-[-0.005em] text-fg-muted">{trans('No settings yet.')}</p>
            ) : null}

            {pasting ? (
                <div className="flex flex-col gap-2">
                    <textarea
                        ref={pasteBox}
                        value={pasteText}
                        onChange={(e) => setPasteText(e.target.value)}
                        rows={6}
                        spellCheck="false"
                        aria-label={trans('Paste a .env')}
                        placeholder={placeholder}
                        className="dash-field h-auto! py-2 font-ui-mono text-[12px]/5 outline-none"
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                e.preventDefault();
                                addPasted();
                            }
                        }}
                    />
                    {pasteError ? <p className="text-[12px]/4 text-status-down">{pasteError}</p> : null}
                    <div className="flex gap-2">
                        <DashButton size="sm" variant="primary" disabled={pasteText.trim() === ''} label={trans('Add these')} onClick={addPasted} />
                        <DashButton
                            size="sm"
                            label={trans('Cancel')}
                            onClick={() => {
                                setPasting(false);
                                setPasteText('');
                                setPasteError(null);
                            }}
                        />
                    </div>
                </div>
            ) : null}

            {!pasting ? (
                <div className="flex flex-wrap items-center gap-2">
                    <DashButton size="sm" icon="plus" label={trans('Add a setting')} onClick={addRow} />
                    <DashButton size="sm" icon="file-fill" label={trans('Paste a .env')} onClick={openPaste} />
                </div>
            ) : null}

            {error ? (
                <p className="text-[12px]/4 text-status-down" role="alert">
                    {error}
                </p>
            ) : null}
            {badNames.size ? (
                <p className="text-[12px]/4 text-status-down" role="alert">
                    {trans('Names use letters, digits and _, and don’t start with a digit.')}
                </p>
            ) : null}
            {compose ? (
                <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                    {trans('They fill in ${NAME} in the Compose file. Pass them to a service under environment, like DATABASE_URL: ${DATABASE_URL}.')}
                </p>
            ) : flags && rows.length ? (
                <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                    {trans('Build: there while it builds. Runtime: there while it runs. Both are on unless you untick one.')}
                </p>
            ) : null}
            {empties ? (
                <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                    {trans(':count without a value are left out.', {
                        count: String(empties),
                    })}
                </p>
            ) : null}
        </div>
    );
}
