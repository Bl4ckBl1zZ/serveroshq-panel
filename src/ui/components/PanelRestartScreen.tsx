'use client';

/** resources/js/components/PanelRestartScreen.vue */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import { holdsUnsavedInput, installPanelRestart, usePanelRestart } from '@/ui/composables/usePanelRestart';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { formatElapsed, reloadHref, type WatchState } from '@/ui/lib/panelHealth';
import { editionAllows, screenShown } from '@/ui/lib/restartDriver';

/**
 * Shown over everything while the panel is away for a restart. It's a modal
 * dialog, so it sits in the browser's top layer (above even the error dialog
 * Inertia opens for a proxy's error page), the page behind it is out of reach
 * of the keyboard and screen readers, and it reloads by itself.
 */
export default function PanelRestartScreen() {
    const { state, retry } = usePanelRestart();
    // Only where this is mounted, and only on a self-hosted panel. serveros.com
    // deploys with a quick reload, and it keeps its proxy's real error pages.
    const allowed = editionAllows(usePage<{ selfHostedEdition?: boolean }>().props);

    // A watch only runs while the listeners are on, so the screen is never up without them.
    useEffect(() => installPanelRestart({ selfHostedEdition: allowed }), [allowed]);

    return screenShown(allowed, state.phase) ? <Screen state={state} retry={retry} /> : null;
}

/** Only mounted in the browser: a watch never starts on the server. */
function Screen({ state, retry }: { state: Readonly<WatchState>; retry: () => Promise<void> }) {
    const root = useRef<HTMLDialogElement>(null);
    const back = state.phase === 'back';

    // Asked when the screen comes up: nothing can be typed behind it.
    const [keeps] = useState(holdsUnsavedInput);
    // Where the page is now, not where it was first opened: Inertia moves on without a reload.
    const [here] = useState(() => reloadHref(window.location.href));
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        const ticker = setInterval(() => setNow(Date.now()), 1000);

        return () => clearInterval(ticker);
    }, []);

    // The dialog itself takes the focus, not "Reload": someone still typing when
    // it comes up would otherwise press Enter and reload, losing what they typed.
    // Chrome lets a second Esc close a modal dialog whatever onCancel does, so
    // closing opens it again.
    function open(): void {
        if (!root.current || root.current.open) return;
        root.current.showModal();
        root.current.focus();
    }

    useEffect(open, []);

    // In <body>, and taking clicks: a dialog of the page that is open behind it hides
    // the app from screen readers and turns pointer events off on <body>.
    return createPortal(
        <dialog
            ref={root}
            tabIndex={-1}
            aria-labelledby="restart-screen-title"
            className="ds-root restart-screen pointer-events-auto m-0 h-full max-h-none w-full max-w-none flex-col items-center justify-center gap-7 overflow-y-auto border-0 bg-(--ds-frame) p-6 text-center font-ui text-(--ds-text) outline-none open:flex"
            data-test="restart-screen"
            onCancel={(event) => event.preventDefault()}
            onClose={open}
        >
            <div className="flex flex-col items-center gap-5" aria-hidden="true">
                <span className="flex h-[36px] w-[32px] text-(--ds-text) [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                <span className="restart-px flex gap-1">
                    {Array.from({ length: 8 }, (_, n) => (
                        <i key={n} />
                    ))}
                </span>
            </div>

            <div role="status" aria-live="polite" className="flex max-w-sm flex-col items-center gap-2">
                <h2 id="restart-screen-title" className="text-lg/7 font-semibold tracking-tight text-balance">
                    {back ? trans('ServerOS is back') : trans('ServerOS is restarting')}
                </h2>
                <p className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                    {back
                        ? trans('Reloading this page.')
                        : keeps
                          ? trans('This usually takes a minute. What you typed stays on this page.')
                          : trans('This usually takes a minute. This page reloads by itself.')}
                </p>
                {state.slow && !back ? (
                    <p className="mt-1 text-[13px]/5 text-pretty text-(--ds-text-muted)">
                        {trans('This is taking longer than usual. The server may still be starting. This page keeps checking.')}
                    </p>
                ) : null}
                {state.retryFailed && !back ? <p className="text-[13px]/5 text-(--ds-text-muted)">{trans('Not answering yet.')}</p> : null}
            </div>

            {!back ? (
                <>
                    <p className="flex items-baseline gap-2 font-ui-mono text-xs/4 text-(--ds-text-faint)">
                        <span>{trans('Elapsed')}</span>
                        <span role="timer" aria-live="off" className="text-(--ds-text-muted) tabular-nums" data-test="restart-elapsed">
                            {formatElapsed(now - (state.since ?? now))}
                        </span>
                    </p>
                    <div className="flex items-center gap-2">
                        {state.slow ? (
                            <button type="button" className={appButtonClasses('secondary', 'md')} disabled={state.checking} onClick={() => void retry()}>
                                {state.checking ? trans('Checking…') : trans('Try again')}
                            </button>
                        ) : null}
                        {/* A plain link: it still works when the checks can't tell the panel is back. */}
                        <a
                            href={here}
                            className={appButtonClasses('quiet', state.slow ? 'md' : 'sm')}
                            data-test="restart-reload"
                            onClick={(event) => {
                                event.preventDefault();
                                window.location.reload();
                            }}
                        >
                            {trans('Reload')}
                        </a>
                    </div>
                </>
            ) : null}
        </dialog>,
        document.body,
    );
}
