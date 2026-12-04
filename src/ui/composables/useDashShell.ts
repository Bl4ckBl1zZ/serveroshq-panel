'use client';

/**
 * resources/js/composables/useDashShell.ts: what the page asks of the
 * workspace shell (its crumbs, which sidebar). Pages register through
 * DashHeader / DashCustomSidebar; the last registration that sets a value wins.
 * A module-level store read with useSyncExternalStore, like the Vue shallowRef.
 */
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

// Registered before paint, so a page's crumbs and sidebar arrive with it.
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
import type { FilledIconName } from '@/ui/components/icons/filledIcons';

export type DashCrumb = {
    label: string;
    href?: string;
    icon?: FilledIconName;
    logo?: string;
    image?: string | null;
};

export type DashSidebarMode = 'app' | 'none' | 'custom';

export type DashShellEntry = {
    crumbs?: DashCrumb[] | null;
    sidebar?: DashSidebarMode;
};

type Registration = { id: number; entry: DashShellEntry };

let registrations: Registration[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const EMPTY: Registration[] = [];

function emit(): void {
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function add(entry: DashShellEntry): number {
    const id = ++nextId;
    registrations = [...registrations, { id, entry }];
    emit();
    return id;
}

function update(id: number, entry: DashShellEntry): void {
    registrations = registrations.map((registration) => (registration.id === id ? { id, entry } : registration));
    emit();
}

function remove(id: number): void {
    registrations = registrations.filter((registration) => registration.id !== id);
    emit();
}

/**
 * Vue's registerDashShell(() => entry), as a hook: registers while the
 * component is mounted and keeps the entry current as its value changes.
 */
export function useRegisterDashShell(entry: DashShellEntry): void {
    const id = useRef<number | null>(null);
    const latest = useRef(entry);
    const signature = JSON.stringify(entry);

    useIsoLayoutEffect(() => {
        latest.current = entry;
    });

    useIsoLayoutEffect(() => {
        id.current = add(latest.current);
        return () => {
            if (id.current !== null) remove(id.current);
            id.current = null;
        };
    }, []);

    useIsoLayoutEffect(() => {
        if (id.current !== null) update(id.current, JSON.parse(signature) as DashShellEntry);
    }, [signature]);
}

/** The Vue name; a hook all the same (call it at the top of a component). */
export const registerDashShell = useRegisterDashShell;

export function useDashShell(): {
    crumbs: DashCrumb[] | null;
    sidebar: DashSidebarMode | null;
} {
    const list = useSyncExternalStore(
        subscribe,
        () => registrations,
        () => EMPTY,
    );
    const entries = list.map((registration) => registration.entry);

    return {
        crumbs: entries.findLast((entry) => entry.crumbs != null)?.crumbs ?? null,
        sidebar: entries.findLast((entry) => entry.sidebar != null)?.sidebar ?? null,
    };
}

/**
 * Vue's <Teleport defer to="#id">: the element with that id once the page is
 * hydrated (the shell renders it), or null on the server and while hydrating.
 */
export function useDashPortalTarget(id: string): HTMLElement | null {
    return useSyncExternalStore(
        noSubscription,
        () => document.getElementById(id),
        () => null,
    );
}

const noSubscription = () => () => {};
