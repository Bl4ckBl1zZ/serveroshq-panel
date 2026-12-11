/** resources/js/components/service/ServiceConsole.vue */
import { LoaderCircle, Lock, ShieldCheck, SquareTerminal, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { createPortal } from 'react-dom';
import InputError from '@/ui/components/InputError';
import ConsolePasskeyUnlock from '@/ui/components/machines/ConsolePasskeyUnlock';
import JobStatusBadge from '@/ui/components/machines/JobStatusBadge';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/components/ui/input-otp';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { useMounted, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { Transition } from '@/ui/lib/transition';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { edit as securityEdit } from '@/ui/routes/security';
import consoleRoutes from '@/ui/routes/workspace/console';

export type ConsoleJob = {
    id: string;
    kind: string;
    command: string | null;
    state: string;
    log: string[];
    result: Record<string, unknown> | null;
    error: { message?: string; next_step?: string } | null;
};

/** v-model:open → open / onOpenChange; emit('ran') → onRan(). */
type Props = {
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    workspaceSlug: string;
    actionUrl: string;
    displayName: string;
    machineName: string;
    container: boolean;
    hasPlan: boolean;
    canRun: boolean;
    jobs: ConsoleJob[];
    consoleLock: {
        twoFactorEnabled: boolean;
        authenticator: boolean;
        passkey: boolean;
        unlockedUntil: string | null;
        minutes: number;
    };
    onRan?: () => void;
};

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

function output(job: ConsoleJob): string[] {
    return job.log[0]?.startsWith('$ ') ? job.log.slice(1) : job.log;
}

export default function ServiceConsole({ open, onOpenChange, workspaceSlug, actionUrl, displayName, machineName, container, hasPlan, canRun, jobs, consoleLock, onRan }: Props) {
    const mounted = useMounted();
    const upgrade = useUpgradeLink();
    const [unlockCode, setUnlockCode] = useState('');
    const [unlockError, setUnlockError] = useState<string | null>(null);
    const [unlocking, setUnlocking] = useState(false);
    // The clock is read after hydration.
    const [now, setNow] = useState<number | null>(null);
    const [command, setCommand] = useState('');
    const [commandError, setCommandError] = useState<string | null>(null);
    const [running, setRunning] = useState(false);
    const consoleInput = useRef<HTMLInputElement>(null);
    const consoleBox = useRef<HTMLDivElement>(null);
    const historyIndex = useRef(-1);

    const close = () => onOpenChange?.(false);

    const unlockedMs = consoleLock.unlockedUntil && now !== null ? Date.parse(consoleLock.unlockedUntil) - now : 0;
    const unlocked = unlockedMs > 0;
    const countdown = (() => {
        const total = Math.max(0, Math.floor(unlockedMs / 1000));

        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
    })();
    const transcript = jobs
        .filter((job) => job.kind === 'service_exec')
        .slice()
        .reverse();

    useEffect(() => {
        const first = setTimeout(() => setNow(Date.now()), 0);
        const clock = setInterval(() => setNow(Date.now()), 1000);

        return () => {
            clearTimeout(first);
            clearInterval(clock);
        };
    }, []);

    useWatch(open, (value) => {
        if (value) requestAnimationFrame(() => consoleInput.current?.focus());
    });

    async function consoleRequest(path: 'unlock' | 'lock', body = {}) {
        return fetch(onWorkspace(path === 'unlock' ? consoleRoutes.unlock(workspaceSlug) : consoleRoutes.lock(workspaceSlug)).url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'X-CSRF-TOKEN': csrf(),
            },
            body: JSON.stringify(body),
        });
    }

    async function unlock(code: string = unlockCode): Promise<void> {
        if (code.length !== 6 || unlocking) return;
        setUnlocking(true);
        setUnlockError(null);
        try {
            const response = await consoleRequest('unlock', {
                code,
            });
            const body = await response.json().catch(() => ({}));
            setUnlockCode('');
            if (!response.ok) {
                setUnlockError(describe(response.status, body));

                return;
            }
            reloadUnlocked();
        } catch (cause) {
            setUnlockError(errorMessage(cause));
        } finally {
            setUnlocking(false);
        }
    }

    function reloadUnlocked(): void {
        router.reload({
            only: ['consoleLock'],
            onFinish: () => requestAnimationFrame(() => consoleInput.current?.focus()),
        });
    }

    async function lock(): Promise<void> {
        setCommandError(null);
        try {
            const response = await consoleRequest('lock');
            if (!response.ok) {
                const body = await response.json().catch(() => ({}));
                setCommandError(describe(response.status, body));

                return;
            }
            router.reload({ only: ['consoleLock'] });
        } catch (cause) {
            setCommandError(errorMessage(cause));
        }
    }

    async function run(): Promise<void> {
        const text = command.trim();
        if (!text || running) return;
        setRunning(true);
        setCommandError(null);
        try {
            const response = await fetch(actionUrl, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({ action: 'exec', command: text }),
            });
            const body = await response.json().catch(() => ({}));
            if (response.ok) {
                setCommand('');
                historyIndex.current = -1;
                onRan?.();
            } else if (body.code === 'console_locked') {
                router.reload({ only: ['consoleLock'] });
            } else if (body.errors) {
                setCommandError(Object.values(body.errors as Record<string, string[]>)[0]?.[0] ?? null);
            } else {
                setCommandError(describe(response.status, body));
            }
        } catch (cause) {
            setCommandError(errorMessage(cause));
        } finally {
            setRunning(false);
        }
    }

    function recall(direction: 1 | -1): void {
        const past = transcript.map((job) => job.command ?? '').reverse();
        historyIndex.current = Math.max(-1, Math.min(past.length - 1, historyIndex.current + direction));
        setCommand(historyIndex.current === -1 ? '' : past[historyIndex.current]);
    }

    const logLengths = transcript.map((job) => job.log.length).join();
    useLayoutEffect(() => {
        if (consoleBox.current) {
            consoleBox.current.scrollTop = consoleBox.current.scrollHeight;
        }
    }, [logLengths]);

    const sheet: ReactElement | null = open ? (
        <div
            className="fixed inset-0 z-50 flex flex-col justify-end"
            onKeyDown={(event) => {
                if (event.key === 'Escape') close();
            }}
        >
            <div className="console-scrim absolute inset-0 bg-black/40" aria-hidden="true" onClick={close} />
            <section
                role="dialog"
                aria-modal="true"
                aria-label={trans('Console')}
                className="console-panel dark workspace-panel relative mx-2 mb-2 flex h-[min(80vh,780px)] flex-col overflow-hidden rounded-2xl border-[0.5px] border-edge-card bg-surface-sidebar font-ui text-fg-primary shadow-[0_-24px_80px_-20px_rgb(0_0_0/0.6)]"
            >
                <header className="flex h-11 shrink-0 items-center gap-2.5 border-b-[0.5px] border-edge bg-surface-main px-4">
                    <SquareTerminal className="size-4 text-fg-muted" strokeWidth={1.75} aria-hidden="true" />
                    <span className="font-ui-mono text-[13px]/5">{displayName}</span>
                    <span className="text-[12.5px] text-fg-faint">{trans('on :machine', { machine: machineName })}</span>
                    {hasPlan && unlocked ? (
                        <span className="ml-auto flex items-center gap-2 text-[12.5px] text-fg-faint">
                            <ShieldCheck className="size-3.5 text-status-live" strokeWidth={2} aria-hidden="true" />
                            {trans('Locks in')}
                            <span className="font-ui-mono tabular-nums">{countdown}</span>
                            <button
                                type="button"
                                className="ml-1 flex size-7 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
                                title={trans('Lock now')}
                                aria-label={trans('Lock now')}
                                onClick={() => void lock()}
                            >
                                <Lock className="size-3.5" strokeWidth={1.75} />
                            </button>
                        </span>
                    ) : null}
                    <button
                        type="button"
                        className={cn('flex size-7 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-primary', !(hasPlan && unlocked) && 'ml-auto')}
                        aria-label={trans('Close console')}
                        onClick={close}
                    >
                        <X className="size-4" strokeWidth={1.75} />
                    </button>
                </header>

                {!hasPlan ? (
                    <div className="flex grow flex-col items-center justify-center gap-5 px-6 py-14 text-center">
                        <div className="flex max-w-md flex-col gap-1.5">
                            <h2 className="text-base font-semibold">{trans('The console needs a plan')}</h2>
                            <p className="text-[13px]/5 text-fg-muted">{trans(':displayName keeps running as it is. Choose a plan to run commands in it again.', { displayName })}</p>
                        </div>
                        {upgrade ? (
                            <Link href={upgrade.href} className="ds-raised-button text-[13px]!">
                                {trans('Choose a plan')}
                            </Link>
                        ) : null}
                    </div>
                ) : !consoleLock.twoFactorEnabled || !unlocked ? (
                    <div className="flex grow flex-col items-center justify-center gap-5 px-6 py-14 text-center">
                        <span className="ds-icon-chip size-12! rounded-xl!" aria-hidden="true">
                            <ShieldCheck className="size-5" strokeWidth={2} />
                        </span>
                        {!consoleLock.twoFactorEnabled ? (
                            <>
                                <div className="flex max-w-md flex-col gap-1.5">
                                    <h2 className="text-base font-semibold">{trans('The console needs two-factor authentication')}</h2>
                                    <p className="text-[13px]/5 text-fg-muted">
                                        {trans('It runs commands on a real machine, so a password alone isn’t enough. Turn on two-factor for your account, then come back to unlock it.')}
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
                                    <h2 className="text-base font-semibold">{trans('Unlock the console')}</h2>
                                    <p className="text-[13px]/5 text-fg-muted">
                                        {consoleLock.authenticator
                                            ? trans('Enter the 6-digit code from your authenticator app. The console stays unlocked for :minutes minutes on this device.', {
                                                  minutes: String(consoleLock.minutes),
                                              })
                                            : trans('Confirm it’s you with your passkey. The console stays unlocked for :minutes minutes on this device.', {
                                                  minutes: String(consoleLock.minutes),
                                              })}
                                    </p>
                                </div>
                                {consoleLock.authenticator ? (
                                    <>
                                        <InputOTP value={unlockCode} onChange={setUnlockCode} maxLength={6} disabled={unlocking} autoFocus onComplete={(code: string) => void unlock(code)}>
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
                ) : (
                    <>
                        <div ref={consoleBox} className="min-h-0 grow overflow-auto px-5 pt-4 pb-2 font-ui-mono text-[12.5px]/5.5" role="log" aria-label={trans('Command output')}>
                            <p className="mb-3 text-fg-faint"># {trans('One-off commands with sh -c, up to a minute each, no interactive input. Each one is recorded with your name.')}</p>
                            {!container ? (
                                <p className="text-fg-faint">{trans('Commands run inside containers, and this service isn’t one.')}</p>
                            ) : transcript.length === 0 ? (
                                <p className="text-fg-faint">
                                    {trans('Nothing run yet. Try')} <span className="text-fg-secondary">{trans('ls -la')}</span> {trans('or')} <span className="text-fg-secondary">{trans('env')}</span>.
                                </p>
                            ) : null}
                            {transcript.map((job) => (
                                <div key={job.id} className="mb-3 flex flex-col gap-0.5">
                                    <div className="flex items-center gap-2">
                                        <span className="text-status-deploying">$</span>
                                        <span className="text-fg-primary">{job.command}</span>
                                        {job.state !== 'succeeded' ? (
                                            <JobStatusBadge state={job.state} className="ml-auto scale-90" />
                                        ) : job.result?.exit_code !== undefined ? (
                                            <span className={cn('ml-auto text-[11px]', job.result.exit_code === 0 ? 'text-fg-faint' : 'text-status-down')}>
                                                {trans('exit :exit_code', {
                                                    exit_code: String(job.result.exit_code ?? ''),
                                                })}
                                            </span>
                                        ) : null}
                                    </div>
                                    {output(job).map((line, i) => (
                                        <div key={i} className="break-words whitespace-pre-wrap text-fg-secondary">
                                            {line}
                                        </div>
                                    ))}
                                    {job.error ? <p className="text-status-down">{jobReason(job.error, trans('That didn’t finish.'), false)}</p> : null}
                                </div>
                            ))}
                        </div>
                        <form
                            className="flex shrink-0 items-center gap-2 border-t-[0.5px] border-edge px-5 py-3 font-ui-mono text-[13px]/5"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void run();
                            }}
                        >
                            <span className="text-status-live" aria-hidden="true">
                                $
                            </span>
                            <span className="sr-only">{trans('Command')}</span>
                            <input
                                ref={consoleInput}
                                value={command}
                                onChange={(event) => setCommand(event.target.value)}
                                type="text"
                                autoComplete="off"
                                spellCheck={false}
                                disabled={!canRun || !container}
                                placeholder={trans('e.g. redis-cli INFO memory')}
                                className="h-6 min-w-0 grow bg-transparent text-fg-primary caret-fg-primary outline-none placeholder:text-fg-faint"
                                onKeyDown={(event) => {
                                    if (event.key === 'ArrowUp') {
                                        event.preventDefault();
                                        recall(1);
                                    } else if (event.key === 'ArrowDown') {
                                        event.preventDefault();
                                        recall(-1);
                                    }
                                }}
                            />
                            {running ? <LoaderCircle className="size-3.5 animate-spin text-fg-faint" strokeWidth={2} aria-hidden="true" /> : <span className="text-[11px] text-fg-faint">{trans('Enter to run')}</span>}
                        </form>
                        {commandError ? <InputError className="px-5 pb-3" message={commandError} /> : null}
                    </>
                )}
            </section>
        </div>
    ) : null;

    const transition = <Transition name="console-sheet">{sheet}</Transition>;

    return mounted ? createPortal(transition, document.body) : null;
}
