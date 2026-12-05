'use client';

/** resources/js/components/TurnstileWidget.vue */
import { useEffect, useImperativeHandle, useRef } from 'react';
import type { Ref } from 'react';

type TurnstileApi = {
    render: (el: HTMLElement, options: Record<string, unknown>) => string;
    reset: (id?: string) => void;
    remove: (id: string) => void;
};

declare global {
    interface Window {
        turnstile?: TurnstileApi;
        onServerOSTurnstile?: () => void;
    }
}

export type TurnstileWidgetHandle = { reset: () => void };

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onServerOSTurnstile';

/** Widgets waiting for the script; its one onload callback renders them all. */
const pending = new Set<() => void>();

function onScriptLoad(): void {
    const waiting = [...pending];
    pending.clear();
    waiting.forEach((render) => render());
}

export default function TurnstileWidget({ siteKey, ref }: { siteKey: string; ref?: Ref<TurnstileWidgetHandle> }) {
    const box = useRef<HTMLDivElement>(null);
    const widget = useRef<string | null>(null);

    useImperativeHandle(ref, () => ({
        reset: () => {
            if (widget.current !== null) window.turnstile?.reset(widget.current);
        },
    }));

    useEffect(() => {
        function render(): void {
            if (!window.turnstile || !box.current || widget.current !== null) return;
            widget.current = window.turnstile.render(box.current, {
                sitekey: siteKey,
                theme: 'auto',
                size: 'flexible',
                appearance: 'interaction-only',
            });
        }

        if (window.turnstile) {
            render();
        } else {
            pending.add(render);
            window.onServerOSTurnstile = onScriptLoad;
            if (!document.querySelector(`script[src="${SCRIPT}"]`)) {
                const script = document.createElement('script');
                script.src = SCRIPT;
                script.async = true;
                script.defer = true;
                document.head.appendChild(script);
            }
        }

        return () => {
            pending.delete(render);
            if (widget.current !== null) window.turnstile?.remove(widget.current);
            // A remount (StrictMode) renders the widget again.
            widget.current = null;
        };
    }, [siteKey]);

    return <div ref={box} />;
}
