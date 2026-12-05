/** resources/js/components/machines/DiskUsagePanel.vue */
import { Check, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import AppButton from '@/ui/components/workspace/AppButton';
import { errorMessage, failIfBad, jobReason, responseError } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { SolarCopy as Copy, SolarHardDrive as HardDrive } from '@/ui/lib/solarIcons';
import { workspacePath } from '@/ui/lib/workspaceRoute';

type Scan = {
    jobId: string;
    state: string;
    finished: boolean;
    error: { message?: string } | null;
    used: number | null;
    available: number | null;
    partial: boolean;
    dirs: { path: string; bytes: number }[];
    suggestions: { title: string; detail: string; command: string | null }[];
};

// The machine gives up on the scan after 45 seconds; this leaves room for a slow queue.
const POLL_LIMIT_MS = 5 * 60_000;

function bytes(value: number | null): string {
    if (value === null) return trans('Unknown');
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let n = value;
    let i = 0;
    while (n >= 1024 && i < units.length - 1) {
        n /= 1024;
        i++;
    }
    return `${n.toFixed(i >= 3 ? 1 : 0)} ${units[i]}`;
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function DiskUsagePanel({ machineId, canManage, online }: { machineId: number; canManage: boolean; online: boolean }) {
    const [scan, setScan] = useState<Scan | null>(null);
    const [scanning, setScanning] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [copied, setCopied] = useState<string | null>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const active = useRef(true);

    useEffect(() => {
        active.current = true;

        return () => {
            active.current = false;
            clearTimeout(timer.current);
        };
    }, []);

    const biggest = scan?.dirs[0]?.bytes ?? 0;

    async function start(): Promise<void> {
        setScanning(true);
        setProblem(null);
        try {
            const response = await fetch(workspacePath(`/machines/${machineId}/disk-usage`), {
                method: 'POST',
                credentials: 'same-origin',
                headers: { Accept: 'application/json', 'X-CSRF-TOKEN': csrf() },
            });
            await failIfBad(response);
            const json = await response.json().catch(() => ({}));
            const jobId = (json as Partial<Scan>).jobId;
            if (!jobId) throw new Error(trans('The scan didn’t start. Try again.'));
            follow(jobId);
        } catch (e) {
            setProblem(errorMessage(e));
            setScanning(false);
        }
    }

    function follow(jobId: string): void {
        const startedAt = Date.now();
        const stop = (message: string) => {
            setScanning(false);
            setProblem(message);
        };
        const tick = async () => {
            if (!active.current) return;
            if (Date.now() - startedAt > POLL_LIMIT_MS) {
                return stop(trans('The scan is taking too long. Try again.'));
            }
            try {
                const response = await fetch(workspacePath(`/machines/${machineId}/disk-usage/${jobId}`), {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                    cache: 'no-store',
                });
                if (!response.ok && response.status < 500) {
                    return stop(await responseError(response));
                }
                const status = (await response.json()) as Scan;
                if (status.finished || status.state === 'stale') {
                    setScanning(false);
                    if (status.state === 'succeeded') {
                        setScan(status);
                    } else {
                        setProblem(
                            status.state === 'stale'
                                ? trans('The machine stopped answering. Check it’s online and try again.')
                                : jobReason(status.error, trans('The scan didn’t finish. Try again.')),
                        );
                    }
                    return;
                }
            } catch {
                // try again on the next tick
            }
            timer.current = setTimeout(tick, 1500);
        };
        void tick();
    }

    async function copy(command: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(command);
            setCopied(command);
            setTimeout(() => {
                setCopied((current) => (current === command ? null : current));
            }, 1500);
        } catch {
            // the clipboard isn't available
        }
    }

    if (!canManage) return null;

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-(--ds-text-muted)">
                    {scan
                        ? trans(':used used, :available free.', {
                              used: bytes(scan.used),
                              available: bytes(scan.available),
                          })
                        : trans('See which folders take the most space, and what’s safe to clear. Nothing is deleted.')}
                </p>
                <AppButton size="sm" disabled={scanning || !online} title={online ? undefined : trans('The machine is offline.')} onClick={() => void start()}>
                    {scanning ? <LoaderCircle className="size-3.5 animate-spin opacity-60" /> : <HardDrive className="size-3.5 opacity-60" />}
                    {scanning ? trans('Scanning the disk') : scan ? trans('Scan again') : trans('See what’s using it')}
                </AppButton>
            </div>

            {problem ? (
                <p className="text-sm text-(--ds-red)" role="alert">
                    {problem}
                </p>
            ) : null}

            {scan ? (
                <>
                    {scan.suggestions.length ? (
                        <ul className="flex flex-col gap-2">
                            {scan.suggestions.map((suggestion) => (
                                <li key={suggestion.title} className="ds-tile px-4 py-3 text-sm">
                                    <p className="font-medium">{suggestion.title}</p>
                                    <p className="mt-0.5 text-pretty text-(--ds-text-muted)">{suggestion.detail}</p>
                                    {suggestion.command ? (
                                        <div className="mt-2 flex items-center gap-2">
                                            <code className="min-w-0 truncate rounded-md bg-(--ds-active) px-2 py-1 font-mono text-[12px]/4">{suggestion.command}</code>
                                            <button
                                                type="button"
                                                className="cursor-pointer rounded-md p-1 text-(--ds-text-muted) hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                aria-label={trans('Copy command')}
                                                onClick={() => void copy(suggestion.command!)}
                                            >
                                                {copied === suggestion.command ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                                            </button>
                                        </div>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="text-sm text-(--ds-text-muted)">
                            {trans('Nothing obvious to clear. If the biggest folders below are data you need, resize the disk with your provider.')}
                        </p>
                    )}

                    {scan.dirs.length ? (
                        <div className="ds-tile divide-y-2 divide-black/5 text-sm dark:divide-black/30">
                            {scan.dirs.map((dir) => (
                                <div key={dir.path} className="flex justify-between gap-3 px-4 py-2">
                                    <span className="min-w-0 truncate font-mono text-[12.5px]">{dir.path}</span>
                                    <span className="flex shrink-0 items-center gap-2.5 tabular-nums">
                                        <span className="h-1.5 w-20 overflow-hidden rounded-full bg-(--ds-active)" aria-hidden="true">
                                            <span
                                                className="block h-full rounded-full bg-(--ds-blue)"
                                                style={{
                                                    width: `${biggest ? (dir.bytes / biggest) * 100 : 0}%`,
                                                }}
                                            />
                                        </span>
                                        {bytes(dir.bytes)}
                                    </span>
                                </div>
                            ))}
                        </div>
                    ) : null}
                    {scan.partial ? <p className="text-[13px] text-(--ds-text-muted)">{trans('The disk is big, so the scan stopped after 45 seconds. Some folders may be missing.')}</p> : null}
                </>
            ) : null}
        </div>
    );
}
