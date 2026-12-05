/** resources/js/components/machines/TrafficTimingDialog.vue */
import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { appButtonClasses } from '@/ui/lib/appButton';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import sitesRoutes from '@/ui/routes/workspace/machines/sites';
import { show as loggingJob } from '@/ui/routes/workspace/machines/sites/logging';
import { show as timingJob } from '@/ui/routes/workspace/machines/sites/timing';

type Change = {
    file: string;
    new: boolean;
    at: string;
    lines: string[];
};

type Plan = {
    changes: Change[];
    check: string;
    reload: string;
    verify: string;
};

/**
 * timing: a copy of the log with response times (nginx, Apache). add: a
 * log of ServerOS's own for a site that writes none. remove: takes out the
 * lines either added.
 */
export type TrafficChange = 'timing' | 'add' | 'remove';

type Props = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    machineId: number;
    site: string;
    label: string;
    mode?: TrafficChange;
    server?: string;
    onApplied?: () => void;
};

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function TrafficTimingDialog({ open, onOpenChange, machineId, site, label, mode = 'timing', server = '', onApplied }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();
    const [plan, setPlan] = useState<Plan | null>(null);
    const [step, setStep] = useState<'loading' | 'ready' | 'applying'>('loading');
    const [error, setError] = useState<string | null>(null);
    const [output, setOutput] = useState<string[]>([]);
    const poll = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const asked = useRef(0);
    const applying = useRef(false);
    const shown = useRef(open);

    useEffect(() => () => clearTimeout(poll.current), []);

    const lineCount = plan?.changes.reduce((sum, c) => sum + c.lines.length, 0) ?? 0;

    function siteArgs() {
        return {
            workspace: page.props.workspace.slug,
            machine: machineId,
            site,
        };
    }

    function base(): string {
        return onWorkspace(mode === 'timing' ? sitesRoutes.timing(siteArgs()) : sitesRoutes.logging(siteArgs())).url;
    }

    function jobUrl(jobId: string): string {
        const args = { ...siteArgs(), job: jobId };

        return onWorkspace(mode === 'timing' ? timingJob(args) : loggingJob(args)).url;
    }

    const copy = (() => {
        const who = server || trans('The web server');
        if (mode === 'add') {
            return {
                title: trans('Start logging this site'),
                intro: trans(
                    ':server writes no access log for :site, so there’s nothing to count. ServerOS can add a log of its own to this site’s config, which it reads and empties. Nothing else changes.',
                    { server: who, site: label },
                ),
                one: trans('It adds this line and changes nothing else:'),
                many: trans('It adds these :count lines and changes nothing else:'),
                button: trans('Add the lines'),
                busy: trans('Adding them…'),
                done: trans('ServerOS logs :site now. Visits show up within a couple of minutes.', { site: label }),
            };
        }
        if (mode === 'remove') {
            return {
                title: trans('Take out ServerOS’s lines'),
                intro: trans('This takes the lines ServerOS added out of :site’s config, and nothing else. ServerOS stops counting what they logged.', { site: label }),
                one: trans('It takes out this line and changes nothing else:'),
                many: trans('It takes out these :count lines and changes nothing else:'),
                button: trans('Take them out'),
                busy: trans('Taking them out…'),
                done: trans('ServerOS’s lines are out of :site’s config.', {
                    site: label,
                }),
            };
        }

        return {
            title: trans('Record response times'),
            intro: trans(
                'The access log of :site doesn’t say how long requests took. ServerOS can add a second access log with times, which it reads instead. Your current log keeps working as it does now.',
                { site: label },
            ),
            one: trans('It adds this line and changes nothing else:'),
            many: trans('It adds these :count lines and changes nothing else:'),
            button: trans('Add the lines'),
            busy: trans('Adding them…'),
            done: trans('Response times are on for :site. They show up for new visits within a couple of minutes.', { site: label }),
        };
    })();

    const safety = (() => {
        if (!plan) return '';
        if (!plan.check && plan.verify) {
            return trans('Each file is backed up on the machine first. Then ServerOS runs :reload and checks it comes back up. If it doesn’t, every file goes back as it was.', { reload: plan.reload });
        }

        return trans('Each file is backed up on the machine first. Then ServerOS runs :check, and if that fails, every file goes back as it was. If it passes, it runs :reload.', {
            check: plan.check,
            reload: plan.reload,
        });
    })();

    /** Waits for the machine to finish the job; resolves with its result. */
    function follow(jobId: string): Promise<Record<string, unknown>> {
        let tries = 0;

        return new Promise((resolve, reject) => {
            const check = async () => {
                try {
                    const response = await fetch(jobUrl(jobId), {
                        credentials: 'same-origin',
                        headers: { Accept: 'application/json' },
                    });
                    const job = await response.json();
                    if (job.state === 'succeeded') {
                        resolve((job.result ?? {}) as Record<string, unknown>);

                        return;
                    }
                    if (['failed', 'refused', 'timed_out', 'cancelled', 'stale'].includes(job.state)) {
                        setOutput(Array.isArray(job.error?.output_tail) ? job.error.output_tail.map(String) : []);
                        reject(new Error(jobReason(job.error, trans('The machine didn’t do it. Try again.'))));

                        return;
                    }
                    if (++tries >= 120) {
                        reject(new Error(trans('The machine is taking a while. Try again in a minute.')));

                        return;
                    }
                    poll.current = setTimeout(check, 1000);
                } catch (e) {
                    reject(e);
                }
            };
            poll.current = setTimeout(check, 800);
        });
    }

    async function ask(apply: boolean): Promise<Record<string, unknown>> {
        const response = await fetch(base(), {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'X-CSRF-TOKEN': csrf(),
            },
            body: JSON.stringify(mode === 'timing' ? { apply } : { apply, action: mode }),
        });
        const body = await response.json().catch(() => ({}));
        if (response.status !== 202) {
            throw new Error(describe(response.status, body));
        }

        return follow(String(body.jobId));
    }

    async function load(): Promise<void> {
        const ticket = ++asked.current;
        setStep('loading');
        setPlan(null);
        setError(null);
        setOutput([]);
        try {
            const result = await ask(false);
            if (ticket !== asked.current) return;
            setPlan({
                changes: Array.isArray(result.changes) ? (result.changes as Change[]) : [],
                check: String(result.check ?? ''),
                reload: String(result.reload ?? ''),
                verify: String(result.verify ?? ''),
            });
            setStep('ready');
        } catch (e) {
            if (ticket !== asked.current) return;
            setError(errorMessage(e));
            setStep('ready');
        }
    }

    async function apply(): Promise<void> {
        applying.current = true;
        setStep('applying');
        setError(null);
        setOutput([]);
        try {
            await ask(true);
            toast.success(copy.done);
            onApplied?.();
            onOpenChange(false);
        } catch (e) {
            if (!shown.current) toast.error(errorMessage(e));
            setError(errorMessage(e));
            setStep('ready');
        } finally {
            applying.current = false;
        }
    }

    // Closing while the change is applied keeps following it, so its result
    // still shows and the site still refreshes.
    useWatch(open, (isOpen) => {
        shown.current = isOpen;
        if (applying.current) return;
        if (isOpen) {
            void load();
        } else {
            asked.current++;
            clearTimeout(poll.current);
        }
    });

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-2xl">
                <div className="flex flex-col gap-1 p-5 pb-4">
                    <DialogTitle className="text-base/6 font-semibold">{copy.title}</DialogTitle>
                    <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">{copy.intro}</DialogDescription>
                </div>

                {step === 'loading' ? (
                    <div className="flex items-center gap-2 border-t border-(--ds-divider) px-5 py-8 text-[13px]/5 text-(--ds-text-muted)">
                        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                        {trans('Asking the machine what it would change…')}
                    </div>
                ) : plan && plan.changes.length > 0 ? (
                    <div className="flex max-h-[55vh] flex-col gap-4 overflow-y-auto border-t border-(--ds-divider) px-5 py-4">
                        <p className="text-[13px]/5 text-(--ds-text-secondary)">{lineCount === 1 ? copy.one : copy.many.replace(':count', String(lineCount))}</p>
                        {plan.changes.map((change, index) => (
                            <section key={index} className="flex min-w-0 flex-col gap-1.5">
                                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                    <span className="min-w-0 font-ui-mono text-[12px] break-all text-(--ds-text)">{change.file}</span>
                                    {change.new ? <span className="rounded-sm bg-(--ds-hover) px-1.5 text-[11px]/4.5 text-(--ds-text-muted)">{trans('New file')}</span> : null}
                                </div>
                                <span className="text-xs text-(--ds-text-faint)">{change.new ? trans('Written by ServerOS') : change.at}</span>
                                <pre className="overflow-x-auto rounded-md border border-(--ds-border) bg-(--ds-field) px-3 py-2 font-ui-mono text-[12px]/5 text-(--ds-text-secondary)">
                                    {change.lines.map((line, n) => (
                                        <code key={n} className={cn('block whitespace-pre', line.trimStart().startsWith('#') && 'text-(--ds-text-faint)')}>
                                            {line}
                                        </code>
                                    ))}
                                </pre>
                            </section>
                        ))}
                        <p className="text-[13px]/5 text-(--ds-text-muted)">{safety}</p>
                    </div>
                ) : null}

                {error ? (
                    <div className="flex flex-col gap-2 border-t border-(--ds-divider) px-5 py-4" role="alert">
                        <p className="text-[13px]/5 text-(--ds-red)">{error}</p>
                        {output.length ? (
                            <pre className="max-h-40 overflow-auto rounded-md border border-(--ds-border) bg-(--ds-field) px-3 py-2 font-ui-mono text-[12px]/5 text-(--ds-text-secondary)">{output.join('\n')}</pre>
                        ) : null}
                    </div>
                ) : null}

                <div className="flex items-center justify-end gap-2 border-t border-(--ds-divider) px-5 py-4">
                    <button type="button" className={appButtonClasses('secondary')} onClick={() => onOpenChange(false)}>
                        {trans('Cancel')}
                    </button>
                    <button type="button" className={appButtonClasses('primary')} disabled={step !== 'ready' || !plan || plan.changes.length === 0} onClick={() => void apply()}>
                        {step === 'applying' ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                        {step === 'applying' ? copy.busy : copy.button}
                    </button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
