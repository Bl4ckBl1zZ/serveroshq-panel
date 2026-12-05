/** resources/js/components/machines/SecurityScan.vue */
import { ChevronDown, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

type Props = {
    machineId: number;
    onFinished?: (issues: number) => void;
};

type Item = { text: string; tone: 'neutral' | 'warn' | 'issue' };
type Check = {
    key: string;
    label: string;
    state: 'scanning' | 'ok' | 'warn' | 'issue' | 'unknown';
    summary: string;
    items: Item[];
};

function placeholders(): Check[] {
    return [
        { key: 'ports', label: trans('Open ports'), state: 'scanning', summary: '', items: [] },
        { key: 'updates', label: trans('Security updates'), state: 'scanning', summary: '', items: [] },
        { key: 'services', label: trans('Services'), state: 'scanning', summary: '', items: [] },
        { key: 'system', label: trans('System'), state: 'scanning', summary: '', items: [] },
    ];
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

function settledIn(checks: Check[], revealed: number, index: number): boolean {
    return index < revealed && checks[index]?.state !== 'scanning';
}

function issuesIn(checks: Check[]): number {
    return checks.filter((c) => c.state === 'issue' || c.state === 'warn').length;
}

const summaryTone: Record<Check['state'], string> = {
    scanning: '',
    ok: 'text-(--ds-text-secondary)',
    warn: 'text-(--ds-amber)',
    issue: 'text-(--ds-red)',
    unknown: 'text-(--ds-text-muted)',
};

const itemTone: Record<Item['tone'], string> = {
    neutral: 'text-(--ds-text-muted)',
    warn: 'text-(--ds-amber)',
    issue: 'text-(--ds-red)',
};

const dotTone: Record<Check['state'], string> = {
    scanning: '',
    ok: 'bg-(--ds-green)',
    warn: 'bg-(--ds-amber)',
    issue: 'bg-(--ds-red)',
    unknown: 'bg-(--ds-text-faint)',
};

const SHOWN = 3;

/** Failed polls in a row before the scan gives up. */
const MAX_FAILURES = 5;

/** The scan stopped answering: what's still scanning is unknown, so the scan can finish. */
export function giveUp(checks: Check[]): Check[] {
    return checks.map((check) => (check.state === 'scanning' ? { ...check, state: 'unknown', summary: trans('Couldn’t check this. Try the scan again.') } : check));
}

export default function SecurityScan({ machineId, onFinished }: Props) {
    const [checks, setChecks] = useState<Check[]>(placeholders);
    const [revealed, setRevealed] = useState(0);
    const [finished, setFinished] = useState(false);
    const [seconds, setSeconds] = useState(0);
    const [opened, setOpened] = useState<string[]>([]);

    // The interval reads the latest values through refs (Vue read them from refs too).
    const checksRef = useRef(checks);
    const onFinishedRef = useRef(onFinished);
    useEffect(() => {
        onFinishedRef.current = onFinished;
    });

    useEffect(() => {
        const startedAt = Date.now();
        let jobId: string | null = null;
        let pollTimer: ReturnType<typeof setTimeout> | undefined;
        let polling = true;
        let shown = 0;
        let done = false;
        let failures = 0;

        async function poll(): Promise<void> {
            if (!polling) return;

            try {
                const query = jobId ? `?job=${jobId}` : '';
                const response = await fetch(workspacePath(`/machines/${machineId}/scan${query}`), {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                    cache: 'no-store',
                });
                // A 4xx won't change by asking again: stop now.
                if (response.status >= 400 && response.status < 500) {
                    failures = MAX_FAILURES;
                    throw new Error('Refused');
                }
                const report = await response.json();
                // An error answer has no checks: keep what's shown and ask again, like a failed request.
                if (!Array.isArray(report?.checks)) throw new Error('No report');

                failures = 0;
                checksRef.current = report.checks;
                setChecks(report.checks);

                if (report.finished) {
                    polling = false;

                    return;
                }
            } catch {
                if (++failures >= MAX_FAILURES) {
                    polling = false;
                    const unanswered = giveUp(checksRef.current);
                    checksRef.current = unanswered;
                    setChecks(unanswered);

                    return;
                }
            }

            if (polling) pollTimer = setTimeout(poll, 2000);
        }

        async function start(): Promise<void> {
            try {
                const response = await fetch(workspacePath(`/machines/${machineId}/scan`), {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json', 'X-CSRF-TOKEN': csrf() },
                });
                jobId = (await response.json()).jobId ?? null;
            } catch {
                jobId = null;
            }

            void poll();
        }

        void start();

        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const revealTimer = setInterval(() => {
            const current = checksRef.current;
            shown = reduced ? current.length : shown + 1;
            setRevealed(shown);
            setSeconds(Math.round((Date.now() - startedAt) / 1000));

            const allSettled = current.every((_, i) => settledIn(current, shown, i));
            if (allSettled && !done) {
                done = true;
                setFinished(true);
                onFinishedRef.current?.(issuesIn(current));
            }
            if (done) {
                clearInterval(revealTimer);
            }
        }, 900);

        return () => {
            polling = false;
            clearTimeout(pollTimer);
            clearInterval(revealTimer);
        };
    }, [machineId]);

    const settled = (index: number) => settledIn(checks, revealed, index);
    const issues = issuesIn(checks);

    function toggle(key: string): void {
        setOpened((list) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]));
    }

    return (
        <div className="flex flex-col gap-3">
            <ul className="divide-y divide-(--ds-divider) overflow-hidden rounded-[10px] border border-(--ds-border)" aria-label={trans('Security scan')}>
                {checks.map((check, index) => (
                    <li key={check.key} className="grid grid-cols-[14px_minmax(0,1fr)] gap-x-3 px-4 py-3 sm:grid-cols-[14px_9rem_minmax(0,1fr)]" aria-busy={!settled(index)}>
                        <span className="flex h-5 items-center justify-center">
                            {!settled(index) ? (
                                <LoaderCircle className="size-3.5 animate-spin text-(--ds-text-faint) motion-reduce:animate-none" strokeWidth={2} aria-hidden="true" />
                            ) : (
                                <span className={cn('size-2 rounded-full', dotTone[check.state])} aria-label={check.state} />
                            )}
                        </span>
                        <span className="text-[13px]/5 font-medium">{check.label}</span>

                        <div className="col-start-2 min-w-0 sm:col-start-3">
                            {!settled(index) ? (
                                <span className="text-[13px]/5 text-(--ds-text-faint)">{trans('Checking…')}</span>
                            ) : (
                                <>
                                    <p className={cn('text-[13px]/5', summaryTone[check.state])}>{check.summary}</p>
                                    {check.items.length ? (
                                        <ul className="mt-1 flex flex-col gap-0.5 font-ui-mono text-xs/4.5">
                                            {(opened.includes(check.key) ? check.items : check.items.slice(0, SHOWN)).map((item) => (
                                                <li key={item.text} className={cn('truncate', itemTone[item.tone])} title={item.text}>
                                                    {item.text}
                                                </li>
                                            ))}
                                        </ul>
                                    ) : null}
                                    {check.items.length > SHOWN ? (
                                        <button
                                            type="button"
                                            className="mt-1 flex cursor-pointer items-center gap-1 rounded-sm text-xs/4.5 font-medium text-(--ds-text-muted) hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                                            aria-expanded={opened.includes(check.key)}
                                            onClick={() => toggle(check.key)}
                                        >
                                            {opened.includes(check.key)
                                                ? trans('Show fewer')
                                                : trans(':count more', {
                                                      count: String(check.items.length - SHOWN),
                                                  })}
                                            <ChevronDown className={cn('size-3 transition-transform', opened.includes(check.key) && 'rotate-180')} strokeWidth={2} />
                                        </button>
                                    ) : null}
                                </>
                            )}
                        </div>
                    </li>
                ))}
            </ul>

            <p className="flex items-center gap-2 text-[13px]/5 text-(--ds-text-muted)" role="status">
                {!finished ? (
                    <>
                        <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" strokeWidth={2} aria-hidden="true" />
                        {trans('Checking your machine…') + ' '}
                    </>
                ) : (
                    <>
                        <span className={cn('size-2 rounded-full', issues ? 'bg-(--ds-amber)' : 'bg-(--ds-green)')} aria-hidden="true" />
                        <span>
                            <span className="font-medium text-(--ds-text)">{issues ? trans(issues === 1 ? ':count thing to look at' : ':count things to look at', { count: String(issues) }) : trans('All clear')}</span>{' '}
                            {trans('· checked in :seconds :value', {
                                seconds: String(seconds ?? ''),
                                value: seconds === 1 ? trans('second') : trans('seconds'),
                            })}
                        </span>
                    </>
                )}
            </p>
        </div>
    );
}
