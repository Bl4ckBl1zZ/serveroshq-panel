/** resources/js/components/agents/AgentSetup.vue */
import { Check, SquareTerminal, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import AiBrandIcon from '@/ui/components/workspace/AiBrandIcon';
import { useIsDark } from '@/ui/composables/useAppearance';
import type { AiBrand } from '@/ui/lib/aiBrands';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import agentsRoutes from '@/ui/routes/workspace/agents';
import AgentSky from './AgentSky';

export type Setup = {
    steps: { key: string; label: string; state: string }[];
    startedAt: string | null;
    region: string | null;
    waiting: number;
    error: string | null;
};

const mark = 'flex size-7 items-center justify-center rounded-full bg-[#0b1a5c] shadow-[0_0_0_2px_rgb(13_31_110),inset_0_0_0_0.5px_rgb(255_255_255/.18)]';

const clockNow = () => Date.now();

export default function AgentSetup({
    setup,
    prompt,
    meta,
    agent,
    agentName,
}: {
    setup: Setup;
    prompt: string;
    /** "acme/shop · main": what it works on, in one line. */
    meta: string;
    agent: string;
    agentName: string;
}) {
    const page = usePage<{ workspace: { slug: string } }>();
    const agentsHref = onWorkspace(agentsRoutes.index(page.props.workspace.slug)).url;

    // The agent's own mark, in its colour; OpenCode has none, so a terminal.
    const brand: { id: AiBrand; colour: string } | null = agent === 'claude' ? { id: 'claude', colour: 'text-[#D97757]' } : agent === 'codex' ? { id: 'codex', colour: 'text-white' } : null;

    const isDark = useIsDark();

    // The clock ticks here, between the page's polls (from the first second after hydration).
    const [now, setNow] = useState<number | null>(null);
    useEffect(() => {
        const first = setTimeout(() => setNow(clockNow()));
        const clock = setInterval(() => setNow(clockNow()), 1000);
        return () => {
            clearTimeout(first);
            clearInterval(clock);
        };
    }, []);

    const elapsed = (() => {
        if (!setup.startedAt || now === null) return null;
        const s = Math.max(0, Math.floor((now - Date.parse(setup.startedAt)) / 1000));

        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    })();

    const done = setup.steps.filter((s) => s.state === 'done').length;
    const dots = Math.min(20, Math.max(1, setup.waiting));

    // Their words, with the line ServerOS adds for a pull request left out.
    const words = prompt.replace(/^You’re working on the open pull request[^\n]*\n+/, '');

    return (
        <div className="relative isolate flex min-h-0 flex-1 overflow-y-auto" role="status" aria-live="polite">
            <AgentSky className="absolute inset-0 -z-10" tone={isDark ? 'dark' : 'cobalt'} />
            <div
                aria-hidden="true"
                className={cn(
                    'pointer-events-none absolute inset-0 -z-10',
                    isDark ? 'bg-[radial-gradient(75%_60%_at_50%_45%,transparent_0%,rgb(6_7_10/.35)_100%)]' : 'bg-[linear-gradient(180deg,rgb(8_26_100/.6)_0%,rgb(8_26_100/.3)_45%,rgb(8_26_100/.15)_100%)]',
                )}
            />

            <div className="m-auto flex w-full max-w-2xl flex-col px-5 py-14 text-white sm:px-8">
                {/* Who's on it: ServerOS's machine and the agent, in one quiet line. */}
                <p className="inline-flex items-center gap-2.5 self-start rounded-full bg-[rgb(2_3_14/.35)] py-1 pr-3.5 pl-1 text-[12.5px]/5 text-white/70 shadow-[inset_0_0_0_0.5px_rgb(255_255_255/.14)] backdrop-blur-md">
                    <span className="flex" aria-hidden="true">
                        <span className={mark}>
                            <img src="/images/landing/serveros-logo.svg" alt="" className="size-3.5 object-contain" />
                        </span>
                        <span className={cn(mark, '-ml-1.5')}>
                            {brand ? <AiBrandIcon brand={brand.id} className={cn('size-3.5', brand.colour)} /> : <SquareTerminal className="size-3.5 text-white" strokeWidth={1.75} />}
                        </span>
                    </span>
                    <span>
                        <span className="font-medium text-white">{setup.error ? trans('Couldn’t start') : trans('Setting up')}</span>
                        <span aria-hidden="true" className="px-1.5 text-white/35">
                            ·
                        </span>
                        {agentName}
                        {setup.region ? (
                            <>
                                <span aria-hidden="true" className="px-1.5 text-white/35">
                                    ·
                                </span>
                                {setup.region}
                            </>
                        ) : null}
                    </span>
                </p>

                <blockquote className="mt-5 line-clamp-6 text-[24px]/[1.22] font-normal tracking-[-0.03em] text-pretty whitespace-pre-line sm:text-[30px]/[1.18]">{words}</blockquote>
                {meta ? <p className="mt-4 text-[13px]/5 text-white/55">{meta}</p> : null}

                <ol className="mt-10 divide-y divide-white/10 overflow-hidden rounded-[14px] bg-[rgb(2_3_14/.38)] shadow-[inset_0_0_0_0.5px_rgb(255_255_255/.14),0_24px_60px_-24px_rgb(2_3_14/.6)] backdrop-blur-md">
                    {setup.steps.map((step) => (
                        <li key={step.key} className="flex h-14 items-center gap-3.5 px-4 sm:px-5">
                            <span
                                className={cn(
                                    'relative flex size-6 shrink-0 items-center justify-center rounded-full',
                                    step.state === 'done' && 'bg-white text-[#0b2a8a]',
                                    step.state === 'failed' && 'bg-[#e5484d] text-white',
                                    (step.state === 'pending' || step.state === 'active') && 'shadow-[inset_0_0_0_1.5px_rgb(255_255_255/.25)]',
                                )}
                                aria-hidden="true"
                            >
                                {step.state === 'done' ? (
                                    <Check className="size-3.5" strokeWidth={3} />
                                ) : step.state === 'failed' ? (
                                    <X className="size-3.5" strokeWidth={3} />
                                ) : step.state === 'active' ? (
                                    <span className="absolute inset-0 animate-spin rounded-full border-[1.5px] border-transparent border-t-white motion-reduce:animate-none" />
                                ) : null}
                            </span>
                            <span
                                className={cn(
                                    'min-w-0 flex-1 truncate text-[14.5px]/5',
                                    step.state === 'pending' && 'text-white/45',
                                    step.state === 'done' && 'text-white/80',
                                    step.state === 'active' && 'agent-setup-shimmer',
                                )}
                            >
                                {step.label}
                            </span>
                            {step.state === 'active' && step.key === 'agents' ? (
                                <span className="flex shrink-0 gap-1" aria-hidden="true">
                                    {Array.from({ length: dots }, (_, i) => i + 1).map((n) => (
                                        <span key={n} className="size-1.5 animate-pulse rounded-full bg-white motion-reduce:animate-none" style={{ animationDelay: `${n * 90}ms` }} />
                                    ))}
                                </span>
                            ) : step.state === 'active' && elapsed ? (
                                <span className="shrink-0 text-[12.5px]/4 text-white/55 tabular-nums">{elapsed}</span>
                            ) : null}
                        </li>
                    ))}
                </ol>

                {setup.error ? (
                    <p className="mt-5 text-[13.5px]/5 text-pretty text-white/85">
                        {setup.error}{' '}
                        <Link href={agentsHref} className="ml-1 font-medium text-white underline decoration-white/40 underline-offset-4 hover:decoration-white">
                            {trans('Back to Agents')}
                        </Link>
                    </p>
                ) : (
                    <p className="mt-5 text-[13px]/5 text-white/60">
                        {trans(
                            'Usually ready in 3 to 5 minutes. You can leave this page: your agents start on their own, and the time it takes to set up isn’t taken from your agent time.',
                        )}{' '}
                        <span className="sr-only">
                            {trans(':done of :total steps done', {
                                done: String(done),
                                total: String(setup.steps.length),
                            })}
                        </span>
                    </p>
                )}
            </div>
        </div>
    );
}
