'use client';

/**
 * Vue's <Transition name="x"> for React, with the same class names
 * (x-enter-from, x-enter-active, x-enter-to, x-leave-from, x-leave-active,
 * x-leave-to), so the CSS in app.css / components.css works unchanged.
 *
 *   <Transition name="notch" onAfterEnter={observe}>
 *       {shown ? <div className="notch">...</div> : null}
 *   </Transition>
 *
 *   // keyed swap, old and new animate at once (Vue's default mode)
 *   <Transition name="notch-swap"><div key={toast.version}>...</div></Transition>
 *
 * The child must be one DOM element (or a component that passes `ref` to its
 * root). `v-if` -> render the child or null; `v-show` is not supported here
 * (toggle a class instead). Like Vue, nothing animates on the first render
 * unless `appear` is set.
 */
import { cloneElement, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

type Phase = 'enter' | 'idle' | 'leave';

interface Entry {
    /** Stable per mounted element (a leaving element keeps its id, so its DOM node stays). */
    id: number;
    key: string;
    element: ReactElement;
    phase: Phase;
    /** out-in: entering waits until the leaving element is gone. */
    waiting?: boolean;
}

let nextId = 0;

export interface TransitionProps {
    name: string;
    children?: ReactNode;
    mode?: 'default' | 'out-in' | 'in-out';
    appear?: boolean;
    onAfterEnter?: (el: HTMLElement) => void;
    onAfterLeave?: (el: HTMLElement) => void;
    onBeforeEnter?: (el: HTMLElement) => void;
    onBeforeLeave?: (el: HTMLElement) => void;
}

function keyOf(el: ReactElement): string {
    return el.key === null ? '__transition_child' : String(el.key);
}

function toEntry(children: ReactNode, phase: Phase): Entry | null {
    return isValidElement(children) ? { id: ++nextId, key: keyOf(children), element: children, phase } : null;
}

export function Transition({ name, children, mode = 'default', appear = false, ...hooks }: TransitionProps) {
    const [entries, setEntries] = useState<Entry[]>(() => {
        const first = toEntry(children, appear ? 'enter' : 'idle');
        return first ? [first] : [];
    });
    const [prevChildren, setPrevChildren] = useState<ReactNode>(children);

    // Derive the list from the new children during render (React's "adjust state on prop change").
    if (children !== prevChildren) {
        setPrevChildren(children);
        const next = toEntry(children, 'enter');
        setEntries((list) => {
            const current = list.filter((e) => e.phase !== 'leave');
            const leaving = list.filter((e) => e.phase === 'leave');
            const same = next && current.find((e) => e.key === next.key);
            if (same) return [...leaving, ...current.map((e) => (e.key === next.key ? { ...e, element: next.element } : { ...e, phase: 'leave' as Phase }))];
            const nowLeaving = [...leaving, ...current.map((e) => ({ ...e, phase: 'leave' as Phase }))];
            if (!next) return nowLeaving;
            if (mode === 'out-in' && nowLeaving.length) return [...nowLeaving, { ...next, waiting: true }];
            return [...nowLeaving, next];
        });
    }

    const done = (id: number, phase: Phase) =>
        setEntries((list) => {
            if (phase === 'leave') {
                const rest = list.filter((e) => e.id !== id);
                const stillLeaving = rest.some((r) => r.phase === 'leave');
                return rest.map((e) => (e.waiting && !stillLeaving ? { ...e, waiting: false } : e));
            }
            return list.map((e) => (e.id === id && e.phase === 'enter' ? { ...e, phase: 'idle' as Phase } : e));
        });

    return (
        <>
            {entries.map((entry) => (entry.waiting ? null : <Item key={entry.id} name={name} entry={entry} onDone={done} hooks={hooks} />))}
        </>
    );
}

function durationOf(el: HTMLElement): number {
    const style = window.getComputedStyle(el);
    const ms = (list: string) => list.split(',').map((s) => (s.trim().endsWith('ms') ? parseFloat(s) : parseFloat(s) * 1000) || 0);
    const longest = (durations: string, delays: string) => {
        const d = ms(durations);
        const l = ms(delays);
        return Math.max(0, ...d.map((v, i) => v + (l[i % l.length] ?? 0)));
    };
    return Math.max(longest(style.transitionDuration, style.transitionDelay), longest(style.animationDuration, style.animationDelay));
}

function Item({
    name,
    entry,
    onDone,
    hooks,
}: {
    name: string;
    entry: Entry;
    onDone: (id: number, phase: Phase) => void;
    hooks: Omit<TransitionProps, 'name' | 'children' | 'mode' | 'appear'>;
}) {
    const node = useRef<HTMLElement | null>(null);
    const { phase, id } = entry;
    // The animation outlives the render that started it, so read the latest callbacks.
    const latest = useRef({ hooks, onDone });
    useIsoLayoutEffect(() => {
        latest.current = { hooks, onDone };
    });

    useIsoLayoutEffect(() => {
        const el = node.current;
        if (!el || phase === 'idle') return;
        const { hooks } = latest.current;
        const kind = phase === 'enter' ? 'enter' : 'leave';
        const from = `${name}-${kind}-from`;
        const active = `${name}-${kind}-active`;
        const to = `${name}-${kind}-to`;
        if (kind === 'enter') hooks.onBeforeEnter?.(el);
        else hooks.onBeforeLeave?.(el);
        el.classList.add(from, active);
        let finished = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
            if (finished) return;
            finished = true;
            el.classList.remove(from, active, to);
            el.removeEventListener('transitionend', onEnd);
            el.removeEventListener('animationend', onEnd);
            const { hooks, onDone } = latest.current;
            if (kind === 'enter') hooks.onAfterEnter?.(el);
            else hooks.onAfterLeave?.(el);
            onDone(id, phase);
        };
        const onEnd = (event: Event) => {
            if (event.target === el) finish();
        };
        const frame = requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                el.classList.remove(from);
                el.classList.add(to);
                el.addEventListener('transitionend', onEnd);
                el.addEventListener('animationend', onEnd);
                timer = setTimeout(finish, durationOf(el) + 50);
            });
        });
        return () => {
            cancelAnimationFrame(frame);
            if (timer) clearTimeout(timer);
            el.removeEventListener('transitionend', onEnd);
            el.removeEventListener('animationend', onEnd);
            if (!finished) el.classList.remove(from, active, to);
        };
    }, [phase]);

    const element = entry.element as ReactElement<{ ref?: Ref<HTMLElement> }>;
    const other = element.props.ref;
    const setNode = useCallback(
        (el: HTMLElement | null) => {
            node.current = el;
            if (typeof other === 'function') other(el);
            else if (other && typeof other === 'object') Object.assign(other, { current: el });
        },
        [other],
    );
    // The child's own ref, merged with ours (React 19 keeps it in props).
    // eslint-disable-next-line react-hooks/refs
    return cloneElement(element, { ref: setNode });
}
