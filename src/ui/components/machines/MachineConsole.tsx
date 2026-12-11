/** resources/js/components/machines/MachineConsole.vue */
import { LoaderCircle, X } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { createPortal } from 'react-dom';
import InputError from '@/ui/components/InputError';
import ConsolePasskeyUnlock from '@/ui/components/machines/ConsolePasskeyUnlock';
import type { DaemonJob } from '@/ui/components/machines/JobLogDialog';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/components/ui/input-otp';
import AppButton from '@/ui/components/workspace/AppButton';
import PickerMenu from '@/ui/components/workspace/PickerMenu';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { useMounted, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarLock as Lock, SolarShieldCheck as ShieldCheck, SolarSquareTerminal as SquareTerminal } from '@/ui/lib/solarIcons';
import { Transition } from '@/ui/lib/transition';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import { edit as securityEdit } from '@/ui/routes/security';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

type ConsoleLock = {
    twoFactorEnabled: boolean;
    authenticator: boolean;
    passkey: boolean;
    unlockedUntil: string | null;
    minutes: number;
};

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

async function post(url: string, body: Record<string, unknown> = {}) {
    const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-CSRF-TOKEN': csrf(),
        },
        body: JSON.stringify(body),
    }).catch((cause: unknown) => cause);
    if (!(response instanceof Response)) {
        return {
            ok: false,
            status: 0,
            body: { error: errorMessage(response) } as Record<string, unknown>,
        };
    }

    return {
        ok: response.ok,
        status: response.status,
        body: (await response.json().catch(() => ({}))) as Record<string, unknown>,
    };
}

function output(job: DaemonJob): string[] {
    const lines = job.log ?? [];

    return lines[0]?.startsWith('$ ') ? lines.slice(1) : lines;
}

export default function MachineConsole({
    machineId,
    machineName,
    containers,
    jobs,
    consoleLock,
    inline = false,
    open = false,
    onOpenChange,
}: {
    machineId: number;
    machineName: string;
    containers: { key: string; name: string }[];
    jobs: DaemonJob[];
    consoleLock: ConsoleLock;
    inline?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
}) {
    const mounted = useMounted();

    const [container, setContainer] = useState<string>(containers[0]?.key ?? '');
    useWatch(containers.map((c) => c.key).join(), () => {
        if (!containers.some((c) => c.key === container)) {
            setContainer(containers[0]?.key ?? '');
        }
    });
    const containerOptions = containers.map((c) => ({ value: c.key, label: c.name }));

    // The clock starts after mount, so the server and the first render agree.
    const [now, setNow] = useState<number | null>(null);
    useIsoLayoutEffect(() => {
        const tick = () => setNow(Date.now());
        tick();
        const clock = setInterval(tick, 1000);
        return () => clearInterval(clock);
    }, []);
    const unlockedMs = consoleLock.unlockedUntil && now !== null ? Date.parse(consoleLock.unlockedUntil) - now : 0;
    const unlocked = unlockedMs > 0;
    const total = Math.max(0, Math.floor(unlockedMs / 1000));
    const countdown = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;

    const [unlockCode, setUnlockCode] = useState('');
    const [unlocking, setUnlocking] = useState(false);
    const [unlockError, setUnlockError] = useState<string | null>(null);

    const [command, setCommand] = useState('');
    const [commandError, setCommandError] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    const input = useRef<HTMLInputElement | null>(null);
    const focusWanted = useRef(false);
    const box = useRef<HTMLDivElement>(null);
    const historyIndex = useRef(-1);
    const poller = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const transcript = jobs
        .filter((job) => job.kind === 'service_exec' && job.service === container)
        .slice()
        .reverse();
    const running = jobs.some((job) => job.kind === 'service_exec' && ['queued', 'running'].includes(job.state));

    // Set when a jobs reload finishes; the effect below then reads the new jobs.
    const pollWanted = useRef(false);
    const [pollCheck, setPollCheck] = useState(0);

    function setInput(el: HTMLInputElement | null): void {
        input.current = el;
        if (el && focusWanted.current) {
            focusWanted.current = false;
            el.focus();
        }
    }

    function focusInput(): void {
        if (input.current) {
            input.current.focus();
        } else {
            // The input shows once the page has the new lock; focus it then.
            focusWanted.current = true;
        }
    }

    async function unlock(code: string = unlockCode): Promise<void> {
        if (code.length !== 6 || unlocking) return;
        setUnlocking(true);
        setUnlockError(null);
        const { ok, status, body } = await post(workspacePath('/console/unlock'), {
            code,
        });
        setUnlocking(false);
        if (!ok) {
            setUnlockError(describe(status, body));
            setUnlockCode('');
            return;
        }
        setUnlockCode('');
        reloadUnlocked();
    }

    function reloadUnlocked(): void {
        router.reload({
            only: ['consoleLock'],
            onFinish: () => requestAnimationFrame(focusInput),
        });
    }

    async function lock(): Promise<void> {
        await post(workspacePath('/console/lock'));
        router.reload({ only: ['consoleLock'] });
    }

    function follow(): void {
        clearTimeout(poller.current);
        poller.current = setTimeout(() => {
            router.reload({
                only: ['jobs'],
                onFinish: () => {
                    pollWanted.current = true;
                    setPollCheck((n) => n + 1);
                },
            });
        }, 1200);
    }

    async function run(): Promise<void> {
        const text = command.trim();
        if (!text || sending || !container) return;
        setSending(true);
        setCommandError(null);
        const { ok, status, body } = await post(workspacePath(`/machines/${machineId}/services/${encodeURIComponent(container)}/actions`), {
            action: 'exec',
            command: text,
        });
        setSending(false);
        if (ok) {
            setCommand('');
            historyIndex.current = -1;
            follow();
        } else if (body.code === 'console_locked') {
            router.reload({ only: ['consoleLock'] });
        } else {
            setCommandError(describe(status, body));
        }
    }

    function recall(direction: 1 | -1): void {
        const past = transcript.map((job) => job.command ?? '').reverse();
        historyIndex.current = Math.max(-1, Math.min(past.length - 1, historyIndex.current + direction));
        setCommand(historyIndex.current === -1 ? '' : past[historyIndex.current]);
    }

    function close(): void {
        onOpenChange?.(false);
    }

    // Vue: onFinish: if ((open || inline) && running) follow(), with the reloaded jobs.
    const afterPoll = useEffectEvent(() => {
        if (!pollWanted.current) return;
        pollWanted.current = false;
        if ((open || inline) && running) follow();
    });
    useEffect(() => {
        afterPoll();
    }, [pollCheck, jobs]);

    const outputKey = transcript.map((job) => (job.log ?? []).length).join();
    useWatch(outputKey, () => {
        if (box.current) box.current.scrollTop = box.current.scrollHeight;
    });

    const onOpen = useEffectEvent((value: boolean) => {
        if (value) {
            requestAnimationFrame(() => input.current?.focus());
            if (running) follow();
        } else {
            clearTimeout(poller.current);
        }
    });
    // Vue: watch(open, ...), not on mount.
    const openSeen = useRef(false);
    useEffect(() => {
        if (!openSeen.current) {
            openSeen.current = true;
            return;
        }
        onOpen(open);
    }, [open]);

    useEffect(() => () => clearTimeout(poller.current), []);

    const sheet: ReactElement | null =
        open || inline ? (
            <div
                className={inline ? 'flex flex-col' : 'fixed inset-0 z-50 flex flex-col justify-end'}
                onKeyDown={(e) => {
                    if (e.key === 'Escape' && !inline) close();
                }}
            >
                {!inline ? <div className="console-scrim absolute inset-0 bg-black/40" aria-hidden="true" onClick={close} /> : null}
                <section
                    role={inline ? 'region' : 'dialog'}
                    aria-modal={inline ? undefined : 'true'}
                    aria-label={trans('Console')}
                    className={cn(
                        'dark workspace-panel relative flex flex-col overflow-hidden bg-[#151514] font-ui text-(--ds-text)',
                        inline
                            ? 'h-[min(62vh,520px)] rounded-[10px] border-[0.5px] border-[#282828] shadow-card'
                            : 'console-panel mx-2 mb-2 h-[min(80vh,780px)] rounded-2xl border border-white/[0.08] shadow-[0_-24px_80px_-20px_rgb(0_0_0/0.6)]',
                    )}
                >
                    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-white/[0.06] bg-[#1b1b1a] px-4">
                        <SquareTerminal className="size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.75} aria-hidden="true" />
                        <span className="shrink-0 text-[13px]/5 font-medium">{machineName}</span>
                        <span className="text-(--ds-text-faint)" aria-hidden="true">
                            /
                        </span>
                        {containers.length ? (
                            <div className="w-64 max-w-[40vw]">
                                <PickerMenu value={container} onValueChange={setContainer} options={containerOptions} />
                            </div>
                        ) : null}
                        {consoleLock.twoFactorEnabled && unlocked ? (
                            <span className="ml-auto flex shrink-0 items-center gap-2 text-[12.5px] text-(--ds-text-faint)">
                                <ShieldCheck className="size-3.5 text-(--ds-green)" strokeWidth={2} aria-hidden="true" />
                                {trans('Locks in')}
                                <span className="font-ui-mono tabular-nums">{countdown}</span>
                                <button
                                    type="button"
                                    className="ml-1 flex size-7 cursor-pointer items-center justify-center rounded-md text-(--ds-text-muted) hover:bg-white/[0.06] hover:text-(--ds-text)"
                                    title={trans('Lock now')}
                                    aria-label={trans('Lock now')}
                                    onClick={() => void lock()}
                                >
                                    <Lock className="size-3.5" strokeWidth={1.75} />
                                </button>
                            </span>
                        ) : null}
                        {!inline ? (
                            <button
                                type="button"
                                className={cn(
                                    'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-(--ds-text-muted) hover:bg-white/[0.06] hover:text-(--ds-text)',
                                    !(consoleLock.twoFactorEnabled && unlocked) && 'ml-auto',
                                )}
                                aria-label={trans('Close console')}
                                onClick={close}
                            >
                                <X className="mi-close size-4" strokeWidth={1.75} />
                            </button>
                        ) : null}
                    </header>

                    {!containers.length ? (
                        <div className="flex grow flex-col items-center justify-center gap-1.5 px-6 text-center">
                            <h2 className="text-[15px]/6 font-semibold">{trans('No containers on this machine')}</h2>
                            <p className="max-w-md text-[13px]/5 text-(--ds-text-muted)">
                                {trans('The console runs commands inside containers. Deploy or adopt one, and it shows up here.')}
                            </p>
                        </div>
                    ) : !consoleLock.twoFactorEnabled ? (
                        <div className="flex grow flex-col items-center justify-center gap-5 px-6 text-center">
                            <div className="flex max-w-md flex-col gap-1.5">
                                <h2 className="text-[15px]/6 font-semibold">{trans('The console needs two-factor authentication')}</h2>
                                <p className="text-[13px]/5 text-(--ds-text-muted)">
                                    {trans(
                                        'It runs commands on a real machine, so a password alone isn’t enough. Turn on two-factor for your account, then come back to unlock it.',
                                    )}
                                </p>
                            </div>
                            <AppButton variant="primary" size="sm" href={securityEdit()}>
                                {trans('Set up two-factor')}
                            </AppButton>
                        </div>
                    ) : now === null ? (
                        // Whether it is unlocked depends on the clock, which starts in the browser.
                        <div className="grow" />
                    ) : !unlocked ? (
                        <form
                            className="flex grow flex-col items-center justify-center gap-4 px-6 text-center"
                            onSubmit={(e) => {
                                e.preventDefault();
                                void unlock();
                            }}
                        >
                            <div className="flex max-w-md flex-col gap-1.5">
                                <h2 className="text-[15px]/6 font-semibold">{trans('Unlock the console')}</h2>
                                <p className="text-[13px]/5 text-(--ds-text-muted)">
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
                                    <InputOTP
                                        value={unlockCode}
                                        onChange={(value: string) => setUnlockCode(value)}
                                        maxLength={6}
                                        disabled={unlocking}
                                        autoFocus
                                        onComplete={(value: string) => void unlock(value)}
                                    >
                                        <InputOTPGroup>
                                            {[1, 2, 3, 4, 5, 6].map((index) => (
                                                <InputOTPSlot key={index} index={index - 1} />
                                            ))}
                                        </InputOTPGroup>
                                    </InputOTP>
                                    <InputError message={unlockError ?? undefined} />
                                    <SubmitButton label={trans('Unlock')} busyLabel={trans('Checking…')} processing={unlocking} disabled={unlockCode.length !== 6} />
                                </>
                            ) : null}
                            {consoleLock.passkey ? <ConsolePasskeyUnlock primary={!consoleLock.authenticator} onUnlocked={reloadUnlocked} /> : null}
                        </form>
                    ) : (
                        <>
                            <div ref={box} className="min-h-0 grow overflow-auto px-5 pt-4 pb-2 font-ui-mono text-[12.5px]/5.5" role="log" aria-label={trans('Command output')}>
                                <p className="mb-3 text-(--ds-text-faint)">
                                    #{' '}
                                    {trans(
                                        'One-off commands with sh -c, up to a minute each, no interactive input. Each one is recorded with your name.',
                                    )}
                                </p>
                                {!transcript.length ? (
                                    <p className="text-(--ds-text-faint)">
                                        {trans('Nothing run here yet. Try')} <span className="text-(--ds-text-secondary)">ls -la</span> {trans('or')}{' '}
                                        <span className="text-(--ds-text-secondary)">env</span>.
                                    </p>
                                ) : null}
                                {transcript.map((job) => (
                                    <div key={job.id} className="mb-3 flex flex-col gap-0.5">
                                        <div className="flex items-center gap-2">
                                            <span className="text-(--ds-green)">$</span>
                                            <span className="text-(--ds-text)">{job.command}</span>
                                            {['queued', 'running'].includes(job.state) ? (
                                                <LoaderCircle className="ml-auto size-3.5 animate-spin text-(--ds-text-faint)" strokeWidth={2} />
                                            ) : job.result?.exit_code !== undefined ? (
                                                <span className={cn('ml-auto text-[11px]', job.result.exit_code === 0 ? 'text-(--ds-text-faint)' : 'text-(--ds-red)')}>
                                                    {trans('exit :exit_code', {
                                                        exit_code: String(job.result.exit_code),
                                                    })}
                                                </span>
                                            ) : null}
                                        </div>
                                        {output(job).map((line, i) => (
                                            <div key={i} className="break-words whitespace-pre-wrap text-(--ds-text-secondary)">
                                                {line}
                                            </div>
                                        ))}
                                        {job.error ? <p className="text-(--ds-red)">{jobReason(job.error, trans('That didn’t finish.'), false)}</p> : null}
                                    </div>
                                ))}
                            </div>
                            <form
                                className="flex shrink-0 items-center gap-2 border-t border-white/[0.06] px-5 py-3 font-ui-mono text-[13px]/5"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    void run();
                                }}
                            >
                                <span className="text-(--ds-green)" aria-hidden="true">
                                    $
                                </span>
                                <span className="sr-only">{trans('Command')}</span>
                                <input
                                    ref={setInput}
                                    value={command}
                                    onChange={(e) => setCommand(e.target.value)}
                                    type="text"
                                    autoComplete="off"
                                    spellCheck={false}
                                    placeholder={trans('e.g. redis-cli INFO memory')}
                                    className="h-6 min-w-0 grow bg-transparent text-(--ds-text) caret-(--ds-text) outline-none placeholder:text-(--ds-text-faint)"
                                    onKeyDown={(e) => {
                                        if (e.key === 'ArrowUp') {
                                            e.preventDefault();
                                            recall(1);
                                        } else if (e.key === 'ArrowDown') {
                                            e.preventDefault();
                                            recall(-1);
                                        }
                                    }}
                                />
                                {sending ? (
                                    <LoaderCircle className="size-3.5 animate-spin text-(--ds-text-faint)" strokeWidth={2} aria-hidden="true" />
                                ) : (
                                    <span className="text-[11px] text-(--ds-text-faint)">{trans('Enter to run')}</span>
                                )}
                            </form>
                            {commandError ? <InputError className="px-5 pb-3" message={commandError} /> : null}
                        </>
                    )}
                </section>
            </div>
        ) : null;

    const transition = <Transition name="console-sheet">{sheet}</Transition>;

    // Vue: <Teleport to="body" :disabled="inline">.
    if (inline) return transition;

    return mounted ? createPortal(transition, document.body) : null;
}
