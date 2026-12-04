/** resources/js/components/home/SetupStep.vue */
import type { MouseEvent, ReactNode } from 'react';
import DashAvatar from '@/ui/components/dash/DashAvatar';
import DashButton from '@/ui/components/dash/DashButton';
import StepLogos from '@/ui/components/home/StepLogos';
import StepMarker from '@/ui/components/home/StepMarker';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

export type SetupStepState = 'done' | 'next' | 'todo' | 'locked';

export type SetupStepResult = {
    summary: string | null;
    logos: { name: string; icon: string | null }[];
    people?: { name: string; avatar: string | null }[];
};

type Props = {
    number: number;
    state: SetupStepState;
    title: string;
    body: string;
    href: string;
    result?: SetupStepResult | null;
    locked?: string | null;
    meta?: string | null;
    nextLabel: string;
    todoLabel: string;
    dialog?: boolean;
    /** The #extra slot. */
    extra?: ReactNode;
    /** The #art slot. */
    art?: ReactNode;
    onAct?: (event: MouseEvent<Element>) => void;
};

export default function SetupStep({ number, state, title, body, href, result = null, locked = null, meta = null, nextLabel, todoLabel, dialog = false, extra, art, onAct }: Props) {
    if (state === 'done') {
        return (
            <Link
                href={href}
                className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tabs px-[18px] py-3 transition-colors duration-100 hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
            >
                <StepMarker state="done" number={number} />
                <span className="flex min-w-0 grow flex-col">
                    <span className="truncate text-[13px]/5 font-medium text-fg-tertiary">{title}</span>
                    <span className="truncate text-[12px]/4 text-fg-muted">{result?.summary ?? body}</span>
                </span>
                {result?.people?.length ? (
                    <span className="isolate flex shrink-0 items-center max-sm:hidden">
                        {result.people.map((person, index) => (
                            <span key={index} className="flex rounded-full border-2 border-surface-card not-last:-mr-1" style={{ zIndex: (result.people?.length ?? 0) - index }}>
                                <DashAvatar src={person.avatar} name={person.name} />
                            </span>
                        ))}
                    </span>
                ) : result?.logos.length ? (
                    <StepLogos logos={result.logos} className="max-sm:hidden" />
                ) : null}
                <FilledIcon name="chevron-right" className="text-fg-secondary" />
            </Link>
        );
    }

    if (state === 'next') {
        return (
            <div className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tabs bg-surface-hover px-[18px] py-5">
                <div className="flex min-w-0 items-start gap-3">
                    <StepMarker state="next" number={number} />
                    <div className="flex max-w-[372px] min-w-0 flex-col gap-1">
                        <h3 className="text-[15px]/5 font-medium tracking-[-0.01em] text-fg-primary">{title}</h3>
                        <p className="text-[13px]/5 text-fg-tertiary">{body}</p>
                        {extra}
                        <div className="flex flex-wrap items-center gap-3 pt-3.5">
                            {dialog ? (
                                <DashButton variant="primary" label={nextLabel} aria-haspopup="dialog" onClick={(e) => onAct?.(e)} />
                            ) : (
                                <DashButton variant="primary" label={nextLabel} href={href} />
                            )}
                            {meta ? <span className="text-[12px]/4 text-fg-tertiary">{meta}</span> : null}
                        </div>
                    </div>
                </div>
                {art ? (
                    <div className="ml-auto flex shrink-0 items-center max-lg:hidden" aria-hidden="true">
                        {art}
                    </div>
                ) : null}
            </div>
        );
    }

    return (
        <div className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tabs px-[18px] py-3">
            <StepMarker state="todo" number={number} />
            <span className="flex min-w-0 grow flex-col">
                <span className={cn('truncate text-[13px]/5 font-medium', state === 'locked' ? 'text-fg-tertiary' : 'text-fg-primary')}>{title}</span>
                <span className="truncate text-[13px]/5 text-fg-tertiary">{body}</span>
            </span>
            {state === 'locked' ? (
                <span className="flex shrink-0 items-center gap-1.5 text-[12px]/4 text-fg-tertiary">
                    <FilledIcon name="lock-fill" size={14} className="text-fg-muted" />
                    <span className="max-sm:hidden">{locked}</span>
                </span>
            ) : (
                <>
                    {meta ? <span className="shrink-0 text-[12px]/4 text-fg-tertiary max-md:hidden">{meta}</span> : null}
                    {dialog ? <DashButton label={todoLabel} aria-haspopup="dialog" onClick={(e) => onAct?.(e)} /> : <DashButton label={todoLabel} href={href} />}
                </>
            )}
        </div>
    );
}
