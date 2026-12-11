/** resources/js/components/machines/DatabaseBrowser.vue */
import hljs from 'highlight.js/lib/core';
import sql from 'highlight.js/lib/languages/sql';
import { LoaderCircle, Play, Search } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { KeyboardEvent, UIEvent } from 'react';
import InputError from '@/ui/components/InputError';
import ConsolePasskeyUnlock from '@/ui/components/machines/ConsolePasskeyUnlock';
import { bytes } from '@/ui/components/machines/serviceFormat';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/components/ui/input-otp';
import { SelectMenu } from '@/ui/components/ui/select/select-menu';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import TickBox from '@/ui/components/workspace/TickBox';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { fixed } from '@/ui/lib/formatting';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { SolarDatabase as DatabaseIcon, SolarDownload as Download, SolarLock as Lock, SolarRefreshCw as RefreshCw, SolarShieldCheck as ShieldCheck } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { edit as securityEdit } from '@/ui/routes/security';
import consoleRoutes from '@/ui/routes/workspace/console';
import servicesRoutes from '@/ui/routes/workspace/machines/services';
import { result as databaseResult } from '@/ui/routes/workspace/machines/services/database';

type Result = {
    database: string | null;
    columns: string[];
    rows: (string | null)[][];
    truncated: boolean;
    changed: number | null;
    error: string | null;
};

type Table = {
    schema: string;
    name: string;
    kind: string;
    rows: number | null;
    bytes: number | null;
};

type Props = {
    machineId: number;
    serviceKey: string;
    engine: 'postgres' | 'mysql';
    consoleLock: {
        twoFactorEnabled: boolean;
        authenticator: boolean;
        passkey: boolean;
        unlockedUntil: string | null;
        minutes: number;
    };
    available: boolean;
};

class DatabaseError extends Error {
    code?: string;

    constructor(message: string, code?: string) {
        super(message);
        this.code = code;
    }
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
    const response = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-CSRF-TOKEN': csrf(),
        },
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
    });

    return {
        ok: response.ok,
        status: response.status,
        body: await response.json().catch(() => ({})),
    };
}

/** The wall clock, read only from handlers. */
const clock = (): number => Date.now();

const FINISHED = ['succeeded', 'failed', 'cancelled', 'timed_out', 'refused'];

hljs.registerLanguage('sql', sql);

// ponytail: only the rows on screen; a full export is a dump, not a query.
// A spreadsheet would run a value starting with = + - @ as a formula
// (a plain number like -2 is just a number).
const formula = /^[=+\-@\t\r]/;
const number = /^[-+]?\d+(\.\d+)?(e[-+]?\d+)?$/i;

function downloadCsv(shown: Result): void {
    const cell = (raw: string | null): string => {
        if (raw === null) return '';
        const value = formula.test(raw) && !number.test(raw) ? `'${raw}` : raw;

        return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    };
    const text = [shown.columns, ...shown.rows].map((row) => row.map(cell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${shown.database ?? 'query'}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function count(value: number | null): string {
    return value === null ? '—' : value.toLocaleString();
}

export default function DatabaseBrowser({ machineId, serviceKey, engine, consoleLock, available }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;
    const mounted = useMounted();
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;

        return () => {
            alive.current = false;
        };
    }, []);

    const base = onWorkspace(
        servicesRoutes.database({
            workspace: slug,
            machine: machineId,
            service: serviceKey,
        }),
    ).url;

    async function ask(payload: { action: 'databases' | 'tables' | 'query'; database?: string | null; query?: string; write?: boolean }): Promise<Result> {
        const sent = await call('POST', base, payload);
        if (!sent.ok) {
            throw new DatabaseError(describe(sent.status, sent.body), sent.body.code as string | undefined);
        }

        const id = sent.body.jobId as string;
        const started = clock();
        while (clock() - started < 100_000) {
            const waited = clock() - started;
            await new Promise((resolve) => setTimeout(resolve, waited < 4000 ? 200 : 1000));
            if (!alive.current) {
                throw new DatabaseError(trans('That was cancelled. Try again.'));
            }
            const status = await call(
                'GET',
                onWorkspace(
                    databaseResult({
                        workspace: slug,
                        machine: machineId,
                        service: serviceKey,
                        job: id,
                    }),
                ).url,
            );
            const state = status.body.state as string | undefined;
            if (!status.ok || !state) {
                throw new DatabaseError(status.ok ? trans('Couldn’t check on it. Try again.') : describe(status.status, status.body));
            }
            if (state === 'succeeded' && status.body.result) {
                return status.body.result as Result;
            }
            if (FINISHED.includes(state)) {
                throw new DatabaseError(jobReason(status.body.error as Parameters<typeof jobReason>[0], trans('The machine couldn’t run that.')));
            }
        }

        throw new DatabaseError(trans('The machine didn’t answer in time.'));
    }

    // Unlocking, as the files tab does it: these are the same people who may
    // open the console. The clock is read after hydration.
    const [now, setNow] = useState<number | null>(null);
    useEffect(() => {
        const first = setTimeout(() => setNow(clock()), 0);
        const timer = setInterval(() => setNow(clock()), 1000);

        return () => {
            clearTimeout(first);
            clearInterval(timer);
        };
    }, []);

    const unlockedMs = consoleLock.unlockedUntil && now !== null ? Date.parse(consoleLock.unlockedUntil) - now : 0;
    const unlocked = consoleLock.twoFactorEnabled && unlockedMs > 0;
    const countdown = (() => {
        const total = Math.max(0, Math.floor(unlockedMs / 1000));

        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
    })();

    const [unlockCode, setUnlockCode] = useState('');
    const [unlockError, setUnlockError] = useState<string | null>(null);
    const [unlocking, setUnlocking] = useState(false);

    async function unlock(code: string = unlockCode): Promise<void> {
        if (code.length !== 6 || unlocking) return;
        setUnlocking(true);
        setUnlockError(null);
        try {
            const response = await call('POST', onWorkspace(consoleRoutes.unlock(slug)).url, {
                code,
            });
            setUnlockCode('');
            if (!response.ok) {
                setUnlockError(describe(response.status, response.body));

                return;
            }
            reloadUnlocked();
        } catch (error) {
            setUnlockError(errorMessage(error));
        } finally {
            setUnlocking(false);
        }
    }

    function reloadUnlocked(): void {
        router.reload({ only: ['consoleLock'] });
    }

    async function lockNow(): Promise<void> {
        try {
            const response = await call('POST', onWorkspace(consoleRoutes.lock(slug)).url);
            if (!response.ok) {
                toast.error(describe(response.status, response.body));

                return;
            }
            router.reload({ only: ['consoleLock'] });
        } catch (error) {
            toast.error(errorMessage(error));
        }
    }

    function failed(error: unknown): string | null {
        if (error instanceof DatabaseError && error.code === 'console_locked') {
            router.reload({ only: ['consoleLock'] });

            return null;
        }

        return errorMessage(error);
    }

    const [databases, setDatabases] = useState<string[]>([]);
    const [database, setDatabase] = useState<string | null>(null);
    const [tables, setTables] = useState<Table[]>([]);
    const [loadingTables, setLoadingTables] = useState(false);
    const [tablesError, setTablesError] = useState<string | null>(null);
    const [tableFilter, setTableFilter] = useState('');

    async function loadTables(name: string | null = database): Promise<void> {
        setLoadingTables(true);
        setTablesError(null);
        try {
            const result = await ask({
                action: 'tables',
                database: name,
            });
            if (result.error) throw new DatabaseError(result.error);
            setTables(
                result.rows.map((row) => ({
                    schema: row[0] ?? '',
                    name: row[1] ?? '',
                    kind: row[2] ?? 'table',
                    rows: row[3] === null ? null : Number(row[3]),
                    bytes: row[4] === null ? null : Number(row[4]),
                })),
            );
        } catch (error) {
            setTablesError(failed(error));
        } finally {
            setLoadingTables(false);
        }
    }

    async function loadDatabases(): Promise<void> {
        setLoadingTables(true);
        setTablesError(null);
        try {
            const result = await ask({ action: 'databases' });
            if (result.error) throw new DatabaseError(result.error);
            const names = result.rows.map((row) => row[0] ?? '');
            setDatabases(names);
            const connected = result.database && names.includes(result.database) ? result.database : null;
            // A PostgreSQL installed on the machine connects to its empty
            // `postgres` database: open the app's own database instead.
            const picked = connected !== null && connected !== 'postgres' ? connected : (names.find((name) => name !== 'postgres') ?? connected ?? names[0] ?? null);
            setDatabase(picked);
            await loadTables(picked);
        } catch (error) {
            setTablesError(failed(error));
        } finally {
            setLoadingTables(false);
        }
    }

    const shownTables = (() => {
        const needle = tableFilter.trim().toLowerCase();

        return needle ? tables.filter((t) => `${t.schema}.${t.name}`.toLowerCase().includes(needle)) : tables;
    })();

    // Postgres tables outside public, and every MySQL table, are named with
    // their schema only where it's needed to tell them apart.
    function tableLabel(table: Table): string {
        return engine === 'postgres' && table.schema !== 'public' ? `${table.schema}.${table.name}` : table.name;
    }

    function quote(name: string): string {
        return engine === 'postgres' ? `"${name.replaceAll('"', '""')}"` : `\`${name.replaceAll('`', '``')}\``;
    }

    const [query, setQuery] = useState('');
    const [allowChanges, setAllowChanges] = useState(false);
    const [running, setRunning] = useState(false);
    const [result, setResult] = useState<Result | null>(null);
    const [runError, setRunError] = useState<string | null>(null);
    const [tookMs, setTookMs] = useState<number | null>(null);

    async function run(text: string = query): Promise<void> {
        if (running || text.trim() === '') return;
        setRunning(true);
        setRunError(null);
        const started = clock();
        try {
            setResult(
                await ask({
                    action: 'query',
                    database,
                    query: text,
                    write: allowChanges,
                }),
            );
            setTookMs(clock() - started);
        } catch (error) {
            setResult(null);
            setRunError(failed(error));
        } finally {
            setRunning(false);
        }
    }

    function browse(table: Table): void {
        const text = `SELECT * FROM ${quote(table.schema)}.${quote(table.name)} LIMIT 100;`;
        setQuery(text);
        void run(text);
    }

    // Coloured copy of the query, drawn behind the (see-through) textarea. The
    // trailing newline keeps a last empty line as tall as the textarea's.
    const highlighted = hljs.highlight(query, { language: 'sql', ignoreIllegals: true }).value + '\n';
    const backdrop = useRef<HTMLPreElement>(null);

    function syncScroll(event: UIEvent<HTMLTextAreaElement>): void {
        const editor = event.currentTarget;
        if (backdrop.current) {
            backdrop.current.scrollTop = editor.scrollTop;
            backdrop.current.scrollLeft = editor.scrollLeft;
        }
    }

    // ⌘ on a Mac, Ctrl elsewhere: both run the query.
    const submitKeys = mounted && /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘↵' : 'Ctrl+↵';

    function onEditorKeydown(event: KeyboardEvent<HTMLTextAreaElement>): void {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void run();
        }
    }

    const opened = useRef(false);
    const open = useEffectEvent(() => {
        if (available && !opened.current && databases.length === 0) {
            opened.current = true;
            void loadDatabases();
        }
    });
    useEffect(() => {
        if (!unlocked) {
            opened.current = false;

            return;
        }
        const timer = setTimeout(open, 0);

        return () => clearTimeout(timer);
    }, [unlocked]);

    if (!available) {
        return (
            <div className="flex flex-col gap-4">
                <div className="ds-tile flex flex-col items-center gap-2 px-6 py-10 text-center">
                    <span className="ds-icon-chip" aria-hidden="true">
                        <DatabaseIcon className="size-4.5" strokeWidth={2} />
                    </span>
                    <p className="max-w-md text-[13px]/5 text-(--ds-text-muted)">{trans('The database opens here while its machine is online and you can manage machines.')}</p>
                </div>
            </div>
        );
    }

    if (!unlocked) {
        return (
            <div className="flex flex-col gap-4">
                <div className="ds-tile flex flex-col items-center gap-4 px-6 py-10 text-center">
                    <span className="ds-icon-chip size-12! rounded-xl!" aria-hidden="true">
                        <ShieldCheck className="size-5" strokeWidth={2} />
                    </span>
                    {!consoleLock.twoFactorEnabled ? (
                        <>
                            <div className="flex max-w-md flex-col gap-1.5">
                                <h2 className="text-base font-semibold">{trans('Databases need two-factor authentication')}</h2>
                                <p className="text-[13px]/5 text-(--ds-text-muted)">
                                    {trans('A database holds your app’s data, so a password alone isn’t enough. Turn on two-factor for your account, then come back.')}
                                </p>
                            </div>
                            <AppButton variant="primary" size="sm" href={securityEdit()}>
                                {trans('Set up two-factor')}
                            </AppButton>
                        </>
                    ) : (
                        <form
                            className="flex flex-col items-center gap-4"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void unlock();
                            }}
                        >
                            <div className="flex max-w-md flex-col gap-1.5">
                                <h2 className="text-base font-semibold">{trans('Unlock to open the database')}</h2>
                                <p className="text-[13px]/5 text-(--ds-text-muted)">
                                    {consoleLock.authenticator
                                        ? trans('Enter the 6-digit code from your authenticator app. Databases, files and the console stay unlocked for :minutes minutes on this device.', {
                                              minutes: String(consoleLock.minutes ?? ''),
                                          })
                                        : trans('Confirm it’s you with your passkey. Databases, files and the console stay unlocked for :minutes minutes on this device.', {
                                              minutes: String(consoleLock.minutes ?? ''),
                                          })}
                                </p>
                            </div>
                            {consoleLock.authenticator ? (
                                <>
                                    <InputOTP value={unlockCode} onChange={setUnlockCode} maxLength={6} disabled={unlocking} onComplete={(code: string) => void unlock(code)}>
                                        <InputOTPGroup>
                                            {[0, 1, 2, 3, 4, 5].map((index) => (
                                                <InputOTPSlot key={index} index={index} />
                                            ))}
                                        </InputOTPGroup>
                                    </InputOTP>
                                    <InputError message={unlockError ?? undefined} />
                                    <SubmitButton label={trans('Unlock')} busyLabel={trans('Checking…')} processing={unlocking} disabled={unlockCode.length !== 6} />
                                </>
                            ) : null}
                            {consoleLock.passkey ? <ConsolePasskeyUnlock primary={!consoleLock.authenticator} onUnlocked={reloadUnlocked} /> : null}
                        </form>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-(--ds-border) bg-(--ds-field)/50 px-3.5 py-2">
                <ShieldCheck className="size-4 shrink-0 text-(--ds-green)" strokeWidth={2} aria-hidden="true" />
                <p className="text-[13px]/5">
                    {trans('Unlocked with two-factor') + ' '}
                    <span className="text-(--ds-text-muted)">
                        {trans('· locks in')} <span className="font-ui-mono tabular-nums">{countdown}</span>
                    </span>
                </p>
                <AppButton size="xs" variant="quiet" className="ml-auto" onClick={() => void lockNow()}>
                    <Lock className="size-3.5" strokeWidth={1.75} />
                    {trans('Lock now')}
                </AppButton>
            </div>

            <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
                <section className="ds-tile flex max-h-[34rem] min-w-0 flex-col overflow-hidden" aria-label={trans('Tables')}>
                    <div className="flex flex-col gap-2 border-b border-(--ds-divider) p-3">
                        <div className="flex items-center gap-2">
                            <SelectMenu<string>
                                value={database}
                                className="min-w-0 grow"
                                options={databases.map((name) => ({
                                    value: name,
                                    label: name,
                                }))}
                                placeholder={trans('Database')}
                                aria-label={trans('Database')}
                                disabled={loadingTables}
                                onValueChange={(name) => {
                                    setDatabase(name);
                                    void loadTables(name);
                                }}
                            />
                            <AppButton size="sm" variant="quiet" disabled={loadingTables} aria-label={trans('Refresh tables')} onClick={() => void loadTables()}>
                                <RefreshCw className={cn('size-3.5', loadingTables && 'animate-spin')} strokeWidth={1.75} />
                            </AppButton>
                        </div>
                        <label className="flex h-8 items-center gap-2 rounded-lg border border-(--ds-border-strong) bg-(--ds-field) px-2.5">
                            <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                            <span className="sr-only">{trans('Filter tables')}</span>
                            <input
                                value={tableFilter}
                                onChange={(event) => setTableFilter(event.target.value)}
                                type="search"
                                placeholder={trans('Filter tables')}
                                className="h-full min-w-0 grow bg-transparent text-[13px]/4 outline-none placeholder:text-(--ds-text-faint)"
                            />
                        </label>
                    </div>

                    <div className="min-h-0 grow overflow-y-auto py-1">
                        {tablesError ? (
                            <p className="px-3 py-3 text-[13px]/5 text-(--ds-red)">{tablesError}</p>
                        ) : loadingTables && tables.length === 0 ? (
                            <p className="flex items-center gap-2 px-3 py-3 text-[13px]/5 text-(--ds-text-muted)">
                                <LoaderCircle className="size-3.5 animate-spin" />
                                {trans('Looking for tables…')}
                            </p>
                        ) : shownTables.length === 0 ? (
                            <p className="px-3 py-3 text-[13px]/5 text-(--ds-text-muted)">{tables.length ? trans('No tables match.') : trans('This database has no tables yet.')}</p>
                        ) : null}
                        {shownTables.map((table) => (
                            <button
                                key={`${table.schema}.${table.name}`}
                                type="button"
                                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-[13px]/5 transition-colors hover:bg-(--ds-row-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                                title={`${table.schema}.${table.name}`}
                                onClick={() => browse(table)}
                            >
                                <span className="min-w-0 grow truncate font-ui-mono">{tableLabel(table)}</span>
                                {table.kind === 'view' ? (
                                    <span className="shrink-0 text-xs text-(--ds-text-faint)">{trans('view')}</span>
                                ) : (
                                    <span className="shrink-0 text-xs text-(--ds-text-faint) tabular-nums" title={bytes(table.bytes)}>
                                        {count(table.rows)}
                                    </span>
                                )}
                            </button>
                        ))}
                    </div>
                </section>

                <section className="flex min-w-0 flex-col gap-3">
                    <div className="ds-tile flex flex-col gap-0 overflow-hidden">
                        <label className="sr-only" htmlFor="database-query">
                            {trans('Query')}
                        </label>
                        <div className="relative">
                            {/* highlight.js escapes the query */}
                            <pre
                                ref={backdrop}
                                aria-hidden="true"
                                className="sql-highlight pointer-events-none absolute inset-0 m-0 [scrollbar-gutter:stable] overflow-hidden px-4 py-3 font-ui-mono text-[13px]/5 break-words whitespace-pre-wrap text-(--ds-text)"
                                dangerouslySetInnerHTML={{ __html: highlighted }}
                            />
                            <textarea
                                id="database-query"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                rows={5}
                                spellCheck={false}
                                placeholder={engine === 'postgres' ? 'SELECT * FROM users LIMIT 10;' : 'SELECT * FROM `users` LIMIT 10;'}
                                className="relative block min-h-24 w-full resize-y [scrollbar-gutter:stable] bg-transparent px-4 py-3 font-ui-mono text-[13px]/5 break-words whitespace-pre-wrap text-transparent caret-(--ds-text) outline-none selection:bg-(--ds-accent-soft) placeholder:text-(--ds-text-faint)"
                                onKeyDown={onEditorKeydown}
                                onScroll={syncScroll}
                            />
                        </div>
                        <div className="flex flex-wrap items-center gap-3 border-t border-(--ds-divider) px-3 py-2">
                            <label className="flex cursor-pointer items-center gap-2 text-[13px]/5">
                                <TickBox value={allowChanges} onValueChange={setAllowChanges} />
                                {trans('Allow changes')}
                            </label>
                            <span className={cn('text-xs text-(--ds-text-muted)', allowChanges && 'text-(--ds-amber)!')}>
                                {allowChanges ? trans('Queries can change and delete data.') : trans('Read-only mode guards against changes by mistake.')}
                            </span>
                            <AppButton variant="primary" size="sm" className="ml-auto" disabled={running || query.trim() === ''} onClick={() => void run()}>
                                {running ? <LoaderCircle className="size-3.5 animate-spin" /> : <Play className="size-3.5" strokeWidth={2} />}
                                {trans('Run')}
                                <kbd className="ml-0.5 font-ui text-[11px] opacity-70" aria-hidden="true">
                                    {submitKeys}
                                </kbd>
                            </AppButton>
                        </div>
                    </div>

                    {runError ? (
                        <p className="rounded-[10px] bg-(--ds-red)/8 px-4 py-3 text-[13px]/5 text-(--ds-red) ring-1 ring-(--ds-red)/20">{runError}</p>
                    ) : result ? (
                        result.error ? (
                            <pre className="overflow-x-auto rounded-[10px] bg-(--ds-red)/8 px-4 py-3 font-ui-mono text-[12.5px]/5 whitespace-pre-wrap text-(--ds-red) ring-1 ring-(--ds-red)/20">{result.error}</pre>
                        ) : result.columns.length === 0 ? (
                            <p className="ds-tile px-4 py-3 text-[13px]/5 text-(--ds-text-muted)">
                                {result.changed === null
                                    ? trans('Done. The query returned no rows.')
                                    : result.changed === 0
                                      ? trans('Done. No rows changed.')
                                      : result.changed === 1
                                        ? trans('Done. 1 row changed.')
                                        : trans('Done. :count rows changed.', {
                                              count: result.changed.toLocaleString(),
                                          })}
                            </p>
                        ) : (
                            <div className="flex min-w-0 flex-col gap-2">
                                <div className="flex items-center gap-2">
                                    <p className="text-xs text-(--ds-text-muted)">
                                        {result.truncated
                                            ? trans('The first :count rows. Add a LIMIT or a WHERE to see others.', {
                                                  count: String(result.rows.length),
                                              })
                                            : result.rows.length === 1
                                              ? trans('1 row')
                                              : trans(':count rows', {
                                                    count: String(result.rows.length),
                                                })}
                                        {tookMs !== null ? <span> · {fixed(tookMs / 1000)} s</span> : null}
                                    </p>
                                    <AppButton size="xs" variant="quiet" className="ml-auto" onClick={() => downloadCsv(result)}>
                                        <Download className="size-3.5" strokeWidth={1.75} />
                                        {trans('Download CSV')}
                                    </AppButton>
                                </div>
                                <div className="ds-tile max-h-[30rem] overflow-auto" role="region" aria-label={trans('Query result')} tabIndex={0}>
                                    <table className="w-full border-collapse text-left text-[12.5px]/5">
                                        <thead className="sticky top-0 bg-(--ds-subtle) text-xs text-(--ds-text-muted)">
                                            <tr>
                                                {result.columns.map((column, i) => (
                                                    <th key={i} className="border-b border-(--ds-divider) px-3 py-2 font-medium whitespace-nowrap">
                                                        {column}
                                                    </th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody className="font-ui-mono">
                                            {result.rows.map((row, r) => (
                                                <tr key={r} className="border-b border-(--ds-divider) last:border-b-0 hover:bg-(--ds-row-hover)">
                                                    {row.map((value, c) => (
                                                        <td key={c} className="max-w-80 truncate px-3 py-1.5 align-top whitespace-nowrap" title={value ?? 'NULL'}>
                                                            {value === null ? <span className="text-(--ds-text-faint) italic">NULL</span> : value}
                                                        </td>
                                                    ))}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        )
                    ) : !running ? (
                        <p className="text-[13px]/5 text-(--ds-text-muted)">{trans('Pick a table to see its rows, or write a query.')}</p>
                    ) : null}
                </section>
            </div>
        </div>
    );
}
