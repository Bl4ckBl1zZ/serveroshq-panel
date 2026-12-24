/** resources/js/components/workspace/AssistantPanel.vue */
import { ArrowUp, ArrowUpRight, Check, Copy, Eye, EyeOff, ImagePlus, Maximize2, Minimize2, Minus, SquarePen, X } from 'lucide-react';
import { Fragment, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ChangeEvent, ClipboardEvent, CSSProperties, KeyboardEvent, Ref } from 'react';
import AssistantAnswer, { codeLabels } from '@/ui/components/workspace/AssistantAnswer';
import AssistantModelPicker from '@/ui/components/workspace/AssistantModelPicker';
import { useAssistant } from '@/ui/composables/useAssistant';
import type { AssistantStep } from '@/ui/composables/useAssistant';
import { useFileDrop } from '@/ui/composables/useFileDrop';
import { useUnsavedWork } from '@/ui/composables/usePanelRestart';
import { createCodeCopier } from '@/ui/lib/codeCopy';
import { listenForAssistantDrops } from '@/ui/lib/fileDrag';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { attachImages } from '@/ui/lib/imageAttach';
import { imageForAi } from '@/ui/lib/imageForAi';
import { Link } from '@/ui/lib/inertia';
import { pagePath } from '@/ui/lib/pagePath';
import { SolarSquare as Square } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';

/** defineExpose({ focus }) */
export type AssistantPanelHandle = { focus(): void };

type Props = {
    onClose?: () => void;
    ref?: Ref<AssistantPanelHandle | null>;
};

const MAX_IMAGES = 4;

const glows = {
    working: 'rgb(0 229 214 / 0.22)',
    waiting: 'rgb(245 158 11 / 0.2)',
    failed: 'rgb(239 68 68 / 0.16)',
} as const;

// The header controls are plain icons: a soft background only on hover.
const headerButton =
    'flex size-8 cursor-pointer items-center justify-center rounded-[7px] text-(--ds-text-muted) transition-colors hover:bg-(--ds-hover) hover:text-(--ds-text) active:bg-(--ds-active)';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

function stateLabel(item: AssistantStep): string {
    switch (item.state) {
        case 'running':
            return trans('Working');
        case 'waiting':
            return trans('Needs your approval');
        case 'done':
            return trans('Done');
        case 'failed':
            return trans('Failed');
        case 'declined':
            return trans('Declined');
        default:
            return trans('Skipped');
    }
}

export default function AssistantPanel({ onClose, ref }: Props) {
    const { items, expanded, setExpanded, follow, setFollow, streaming, activity, allowance, send, decide, stop, clear, composer: draft, setComposer: setDraft } = useAssistant();

    const panel = useRef<HTMLElement>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    const filePicker = useRef<HTMLInputElement>(null);
    const scroller = useRef<HTMLDivElement>(null);
    /** Whether the chat was scrolled to (near) its end before the last change. */
    const atBottom = useRef(true);
    const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [attachments, setAttachments] = useState<string[]>([]);
    /** The images as they are now: reading one takes a moment, and the message may be sent meanwhile. */
    const attached = useRef<string[]>([]);
    useUnsavedWork(attachments.length > 0);
    const [attachNote, setAttachNote] = useState<string | null>(null);
    const [copied, setCopied] = useState<number | null>(null);
    // The copied state lives on the button itself (see createCodeCopier), so the
    // answer is not rendered again and keeps focus, selection and scroll.
    const [codeCopier] = useState(() =>
        createCodeCopier({
            write: (text) => navigator.clipboard.writeText(text),
            labels: codeLabels,
        }),
    );

    const suggestions = [
        trans('Deploy a web app with Postgres and Redis'),
        trans('Set up deploys on every push to GitHub'),
        trans('Something on my server looks broken, can you look?'),
        trans('How do I point my domain at an app?'),
    ];

    const empty = items.length === 0;

    const thinking = streaming && !items.some((item) => item.kind === 'step' && (item.state === 'running' || item.state === 'waiting'));

    const waitingOnYou = items.some((item) => item.kind === 'step' && item.state === 'waiting');

    const glow = activity ? glows[activity] : 'transparent';

    const allowanceLow = allowance ? allowance.limit - allowance.used <= Math.max(1, Math.ceil(allowance.limit * 0.2)) : false;

    const allowanceLine = (() => {
        const a = allowance;
        if (!a) return null;
        const left = Math.max(0, a.limit - a.used);
        return trans(':left of :limit messages left this hour.', {
            left: String(left),
            limit: String(a.limit),
        });
    })();

    function resize() {
        const el = input.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 148)}px`;
    }

    function showAttachments(images: string[]) {
        attached.current = images;
        setAttachments(images);
    }

    function ask(text = draft) {
        if ((!text.trim() && attachments.length === 0) || streaming) return;
        void send(text, attachments);
        setDraft('');
        showAttachments([]);
        setAttachNote(null);
        requestAnimationFrame(resize);
    }

    // Reference images: picked, pasted or dropped, shrunk to what a model reads.
    async function attach(files: Iterable<File>) {
        setAttachNote(null);
        const note = await attachImages(
            files,
            {
                count: () => attached.current.length,
                add: (src) => {
                    // Another paste or drop may have filled the list while this one was shrinking.
                    if (attached.current.length < MAX_IMAGES) showAttachments([...attached.current, src]);
                },
            },
            MAX_IMAGES,
            imageForAi,
        );
        if (note === 'only-images') setAttachNote(trans('Only images can be attached here.'));
        else if (note === 'limit')
            setAttachNote(
                trans('Up to :count images a message.', {
                    count: String(MAX_IMAGES),
                }),
            );
        else if (note === 'unreadable') setAttachNote(trans('That image couldn’t be read.'));
    }

    function onPick(event: ChangeEvent<HTMLInputElement>) {
        const picker = event.target;
        void attach(Array.from(picker.files ?? []));
        picker.value = '';
    }

    function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
        if (files.length === 0) return;
        event.preventDefault();
        void attach(files);
    }

    // Dropped anywhere on the panel or in the gap beside it.
    const { over: dropping, refused: dropRefused, listen } = useFileDrop((files) => void attach(files), { imagesOnly: true });
    useEffect(() => (panel.current ? listenForAssistantDrops(panel.current, listen) : undefined), [listen]);

    function onKeydown(event: KeyboardEvent<HTMLTextAreaElement>) {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            ask();
        }
    }

    async function copy(index: number, text: string) {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(index);
            if (copyTimer.current) clearTimeout(copyTimer.current);
            copyTimer.current = setTimeout(() => setCopied(null), 1500);
        } catch {}
    }

    useEffect(
        () => () => {
            if (copyTimer.current) clearTimeout(copyTimer.current);
        },
        [],
    );

    useEffect(() => () => codeCopier.dispose(), [codeCopier]);

    function onScroll() {
        const el = scroller.current;
        if (!el) return;
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    }

    const progress = items.map((item) => (item.kind === 'step' ? `${item.state}${item.summary ?? ''}` : item.text.length)).join();

    useWatch(progress, () => {
        const el = scroller.current;
        if (!el) return;
        if (atBottom.current || !streaming) {
            el.scrollTop = el.scrollHeight;
        }
    });

    function focus() {
        input.current?.focus();
    }

    useImperativeHandle(ref, () => ({ focus }), []);

    return (
        <section ref={panel} className="relative isolate flex h-full min-h-0 flex-col overflow-hidden font-ui text-(--ds-text)" aria-label={trans('Ask AI')}>
            <div className="assistant-glow pointer-events-none absolute inset-0 -z-10" style={{ '--assistant-glow': glow } as CSSProperties} aria-hidden="true" />
            <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-(--ds-divider) pr-2 pl-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/images/landing/serveros-logo.svg" alt="" className="size-4 shrink-0 object-contain invert dark:invert-0" />
                <h2 className="grow text-[14px]/5 font-medium">{trans('Ask AI')}</h2>
                <div className="flex items-center gap-0.5">
                    <button
                        type="button"
                        className={cn(headerButton, focusRing, follow ? 'text-(--ds-text)!' : '')}
                        title={follow ? trans('Following along: the page goes where Ask AI works') : trans('Follow along')}
                        aria-label={trans('Follow along')}
                        aria-pressed={follow}
                        onClick={() => setFollow(!follow)}
                    >
                        {follow ? <Eye className="size-3.5" strokeWidth={1.7} /> : <EyeOff className="size-3.5" strokeWidth={1.7} />}
                    </button>
                    {!empty ? (
                        <button
                            type="button"
                            className={cn(headerButton, focusRing)}
                            title={trans('New chat')}
                            aria-label={trans('New chat')}
                            onClick={() => {
                                clear();
                                focus();
                            }}
                        >
                            <SquarePen className="size-3.5" strokeWidth={1.7} />
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className={cn(headerButton, focusRing, 'max-lg:hidden')}
                        title={expanded ? trans('Shrink') : trans('Expand')}
                        aria-label={expanded ? trans('Shrink panel') : trans('Expand panel')}
                        aria-pressed={expanded}
                        onClick={() => setExpanded(!expanded)}
                    >
                        {expanded ? <Minimize2 className="mi-shrink size-3.5" strokeWidth={1.7} /> : <Maximize2 className="mi-grow size-3.5" strokeWidth={1.7} />}
                    </button>
                    <button
                        type="button"
                        className={cn(headerButton, focusRing)}
                        title={trans('Close')}
                        aria-label={trans('Close')}
                        onClick={() => onClose?.()}
                    >
                        <X className="mi-close size-3.5" strokeWidth={1.7} />
                    </button>
                </div>
            </header>

            <div ref={scroller} className="assistant-scroll min-h-0 grow overflow-y-auto overscroll-contain px-4" onScroll={onScroll}>
                {empty ? (
                    <div className="mx-auto flex min-h-full w-full max-w-[720px] flex-col justify-end pb-4">
                        <p className="text-[20px]/7 font-medium tracking-[-0.01em]">{' ' + trans('What can I do for you?') + ' '}</p>
                        <p className="mt-1 text-[13px]/5 text-(--ds-text-muted)">
                            {' ' +
                                trans(
                                    'Ask a question, or tell me what to do: deploy an app, set up a workflow, look into a problem. You watch me work, and every change waits for your approval.',
                                ) +
                                ' '}
                        </p>
                        <ul className="mt-5 flex flex-col gap-2">
                            {suggestions.map((suggestion) => (
                                <li key={suggestion}>
                                    <button
                                        type="button"
                                        className={cn('assistant-key w-full cursor-pointer rounded-[8px] px-3 py-2 text-left text-[13px]/5', focusRing)}
                                        onClick={() => ask(suggestion)}
                                    >
                                        {suggestion}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : (
                    <ol className="mx-auto flex w-full max-w-[720px] flex-col gap-3 py-5" aria-live="polite">
                        {items.map((item, index) => (
                            <li
                                key={item.kind === 'step' ? item.id : `i${index}`}
                                className={cn('flex flex-col', item.kind === 'user' && 'items-end', item.kind === 'user' && index > 0 && 'mt-3')}
                            >
                                {item.kind === 'user' ? (
                                    <>
                                        {item.images?.length ? (
                                            <div className="mb-1.5 flex max-w-[85%] flex-wrap justify-end gap-1.5">
                                                {item.images.map((image, n) => (
                                                    // eslint-disable-next-line @next/next/no-img-element
                                                    <img
                                                        key={n}
                                                        src={image}
                                                        alt={trans('Image :n you sent', {
                                                            n: String(n + 1),
                                                        })}
                                                        className="size-20 rounded-[8px] object-cover shadow-[0_0_0_1px_var(--ds-border)]"
                                                    />
                                                ))}
                                            </div>
                                        ) : null}
                                        {item.text ? <p className="assistant-bubble max-w-[85%] rounded-[8px] px-3.5 py-2 text-[13px]/5 break-words whitespace-pre-wrap">{item.text}</p> : null}
                                    </>
                                ) : item.kind === 'error' ? (
                                    <p className="text-[13px]/5 text-(--ds-red)">{item.text}</p>
                                ) : item.kind === 'step' && item.approval && item.state === 'waiting' ? (
                                    <div className="agent-approval overflow-hidden rounded-[10px] border border-(--ds-border) bg-(--ds-frame)">
                                        <div className="flex items-start gap-2.5 px-3.5 pt-3">
                                            <span className={cn('mt-1 size-2 shrink-0 rounded-full', item.approval.destructive ? 'bg-(--ds-red)' : 'bg-(--ds-amber)')} aria-hidden="true" />
                                            <div className="min-w-0 grow">
                                                <p className="text-[13px]/5 font-medium">{item.title}</p>
                                                <p className="text-[12px]/4 text-(--ds-text-muted)">
                                                    {item.approval.destructive ? trans('This can’t be undone. Check it before you approve.') : trans('Ask AI wants to make this change.')}
                                                </p>
                                            </div>
                                        </div>
                                        {item.approval.fields.length ? (
                                            <dl className="mx-3.5 mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-[7px] bg-(--ds-panel) px-3 py-2 text-[12px]/4">
                                                {item.approval.fields.map((field) => (
                                                    <Fragment key={field.label}>
                                                        <dt className="text-(--ds-text-muted)">{field.label}</dt>
                                                        <dd className="max-h-60 min-w-0 overflow-y-auto font-mono break-words whitespace-pre-wrap text-(--ds-text-secondary)">{field.value}</dd>
                                                    </Fragment>
                                                ))}
                                            </dl>
                                        ) : null}
                                        <div className="flex flex-wrap items-center gap-1.5 px-3.5 py-3">
                                            <button
                                                type="button"
                                                data-agent-approve={item.id}
                                                className={cn(
                                                    'flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] px-3 text-[12px]/4 font-medium transition-[scale,background-color] active:scale-[0.97] disabled:cursor-default disabled:opacity-50',
                                                    focusRing,
                                                    item.approval.destructive
                                                        ? 'bg-(--ds-red) text-white hover:bg-[color-mix(in_srgb,var(--ds-red)_88%,black)] dark:bg-[color-mix(in_srgb,var(--ds-red)_75%,black)] dark:hover:bg-[color-mix(in_srgb,var(--ds-red)_65%,black)]'
                                                        : 'bg-(--ds-primary-bg) text-(--ds-primary-text) hover:bg-(--ds-primary-bg-hover)',
                                                )}
                                                disabled={streaming}
                                                onClick={() => void decide(item, true)}
                                            >
                                                <Check className="size-3.5" strokeWidth={2.2} />
                                                {trans('Approve')}
                                            </button>
                                            {!item.approval.alwaysAsk ? (
                                                <button
                                                    type="button"
                                                    className={cn('assistant-key h-7 cursor-pointer rounded-[7px] px-2.5 text-[12px]/4', focusRing)}
                                                    disabled={streaming}
                                                    title={trans('Approve this and any other change in this chat that can be undone')}
                                                    onClick={() => void decide(item, true, true)}
                                                >
                                                    {trans('Approve all in this chat')}
                                                </button>
                                            ) : null}
                                            <button
                                                type="button"
                                                className={cn(
                                                    'h-7 cursor-pointer rounded-[7px] px-2.5 text-[12px]/4 text-(--ds-text-muted) hover:text-(--ds-text) disabled:cursor-default disabled:opacity-50',
                                                    focusRing,
                                                )}
                                                disabled={streaming}
                                                onClick={() => void decide(item, false)}
                                            >
                                                {trans('Decline')}
                                            </button>
                                        </div>
                                    </div>
                                ) : item.kind === 'step' ? (
                                    <div className="agent-step flex min-w-0 items-start gap-2 text-[12.5px]/5">
                                        <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center" title={stateLabel(item)}>
                                            {item.state === 'running' ? (
                                                <span className="assistant-pulse size-2 rounded-full" />
                                            ) : item.state === 'done' ? (
                                                <Check className="size-3.5 text-(--ds-green)" strokeWidth={2.2} />
                                            ) : item.state === 'failed' ? (
                                                <X className="size-3.5 text-(--ds-red)" strokeWidth={2.2} />
                                            ) : (
                                                <Minus className="size-3.5 text-(--ds-text-muted)" strokeWidth={2} />
                                            )}
                                            <span className="sr-only">{stateLabel(item)}</span>
                                        </span>
                                        <div className="min-w-0 grow">
                                            <p className="flex min-w-0 items-baseline gap-1.5">
                                                <span title={item.title} className={cn('line-clamp-2 min-w-0', item.state === 'running' ? 'assistant-thinking' : 'text-(--ds-text-secondary)')}>
                                                    {item.title}
                                                </span>
                                                {item.detail ? (
                                                    <span className="shrink-[2] truncate text-(--ds-text-muted)" title={item.detail}>
                                                        {item.detail}
                                                    </span>
                                                ) : null}
                                            </p>
                                            {item.summary && item.state !== 'done' ? (
                                                <p className={cn('text-[12px]/4', item.state === 'failed' ? 'text-(--ds-red)' : 'text-(--ds-text-muted)')}>{item.summary}</p>
                                            ) : null}
                                        </div>
                                        {item.state === 'done' && item.summary && item.summary !== 'Done' ? (
                                            <span className="max-w-2/5 min-w-0 shrink-0 truncate text-right text-[12px]/5 text-(--ds-text-muted)" title={item.summary}>
                                                {item.summary}
                                            </span>
                                        ) : null}
                                        {pagePath(item.url) ? (
                                            <Link
                                                href={pagePath(item.url)!}
                                                className={cn(
                                                    'flex size-5 shrink-0 items-center justify-center rounded-[5px] text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text)',
                                                    focusRing,
                                                )}
                                                title={trans('Open')}
                                                aria-label={trans('Open')}
                                            >
                                                <ArrowUpRight className="size-3.5" strokeWidth={1.8} />
                                            </Link>
                                        ) : null}
                                    </div>
                                ) : item.kind === 'text' ? (
                                    <>
                                        <AssistantAnswer text={item.text} index={index} copier={codeCopier} />
                                        {!(streaming && index === items.length - 1) ? (
                                            <div className="mt-1 -ml-1.5 flex items-center">
                                                <button
                                                    type="button"
                                                    className={cn(
                                                        'flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[12px]/4 text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text)',
                                                        focusRing,
                                                    )}
                                                    aria-label={copied === index ? trans('Copied') : trans('Copy answer')}
                                                    title={copied === index ? trans('Copied') : trans('Copy')}
                                                    onClick={() => void copy(index, item.text)}
                                                >
                                                    {copied === index ? (
                                                        <Check className="mi-pop size-3.5 text-(--ds-green)" strokeWidth={2} />
                                                    ) : (
                                                        <Copy className="mi-copy size-3.5" strokeWidth={1.75} />
                                                    )}
                                                    {copied === index ? trans('Copied') : trans('Copy answer')}
                                                </button>
                                            </div>
                                        ) : null}
                                    </>
                                ) : null}
                            </li>
                        ))}

                        {thinking ? (
                            <li>
                                <p className="assistant-thinking text-[13px]/5">{' ' + trans('Thinking…') + ' '}</p>
                            </li>
                        ) : null}
                    </ol>
                )}
            </div>

            <form
                className="mx-auto w-full max-w-[744px] shrink-0 px-3 pt-1 pb-3"
                onSubmit={(e) => {
                    e.preventDefault();
                    ask();
                }}
            >
                {attachments.length ? (
                    <div className="mb-2 flex flex-wrap gap-1.5" aria-label={trans('Images to send')}>
                        {attachments.map((image, n) => (
                            <div key={n} className="group relative">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={image} alt={trans('Image :n', { n: String(n + 1) })} className="size-14 rounded-[8px] object-cover shadow-[0_0_0_1px_var(--ds-border)]" />
                                <button
                                    type="button"
                                    className={cn(
                                        'absolute -top-1.5 -right-1.5 flex size-5 cursor-pointer items-center justify-center rounded-full bg-(--ds-text) text-(--ds-frame) shadow-sm',
                                        focusRing,
                                    )}
                                    aria-label={trans('Remove image :n', { n: String(n + 1) })}
                                    onClick={() => showAttachments(attached.current.filter((_, i) => i !== n))}
                                >
                                    <X className="size-3" strokeWidth={2.4} />
                                </button>
                            </div>
                        ))}
                    </div>
                ) : null}
                {attachNote ? (
                    <p className="mb-2 text-[12px]/4 text-(--ds-text-muted)" role="status">
                        {attachNote}
                    </p>
                ) : null}
                <div className={cn('assistant-input relative rounded-[10px] px-3 pt-2 pb-1.5', dropping && 'outline-2 outline-(--ds-ring)')}>
                    {dropping ? (
                        <span
                            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[10px] bg-(--ds-frame) text-[13px]/5 font-medium text-(--ds-text)"
                            aria-hidden="true"
                        >
                            {dropRefused ? trans('Only images can be attached here.') : trans('Drop images to attach')}
                        </span>
                    ) : null}
                    <label htmlFor="assistant-input" className="sr-only">
                        {trans('Ask or tell Ask AI what to do')}
                    </label>
                    <textarea
                        id="assistant-input"
                        ref={input}
                        value={draft}
                        rows={1}
                        placeholder={waitingOnYou ? trans('Approve above, or say what to do instead…') : trans('Ask, or tell me what to do…')}
                        className="block max-h-37 min-h-7 w-full resize-none bg-transparent py-1 text-[13px]/5 text-(--ds-text) outline-none placeholder:text-(--ds-text-muted)"
                        onChange={(e) => setDraft(e.target.value)}
                        onInput={resize}
                        onKeyDown={onKeydown}
                        onPaste={onPaste}
                    />
                    <input ref={filePicker} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple className="sr-only" tabIndex={-1} onChange={onPick} />
                    <div className="mt-1 flex items-center gap-1">
                        <button
                            type="button"
                            className={cn(
                                '-ml-1.5 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text) disabled:cursor-default disabled:opacity-50',
                                focusRing,
                            )}
                            disabled={attachments.length >= MAX_IMAGES}
                            aria-label={trans('Add images')}
                            title={trans('Add images. You can paste or drop them too.')}
                            onClick={() => filePicker.current?.click()}
                        >
                            <ImagePlus className="size-4" strokeWidth={1.9} />
                        </button>
                        <span className="grow" />
                        <AssistantModelPicker mode="button" />
                        {streaming ? (
                            <button
                                type="button"
                                className={cn('assistant-key flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[7px]', focusRing)}
                                aria-label={trans('Stop')}
                                title={trans('Stop')}
                                onClick={stop}
                            >
                                <Square className="size-3" fill="currentColor" />
                            </button>
                        ) : (
                            <button
                                type="submit"
                                className={cn('assistant-key flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[7px] disabled:cursor-default', focusRing)}
                                disabled={!draft.trim() && attachments.length === 0}
                                aria-label={trans('Send')}
                                title={trans('Send')}
                            >
                                <ArrowUp className="size-4" strokeWidth={2.2} />
                            </button>
                        )}
                    </div>
                </div>
                <div className="mt-2 space-y-0.5 text-center text-[12px]/4 text-(--ds-text-muted)">
                    <p>
                        {' ' + trans('Changes wait for your approval. Answers can be wrong.') + ' '}
                        <AssistantModelPicker mode="note" />
                    </p>
                    {allowanceLine ? <p className={cn(allowanceLow && 'text-(--ds-amber)')}>{allowanceLine}</p> : null}
                </div>
            </form>
        </section>
    );
}
