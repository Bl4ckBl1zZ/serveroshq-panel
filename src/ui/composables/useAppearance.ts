/** resources/js/composables/useAppearance.ts */
import { useEffect, useSyncExternalStore } from 'react';
import type { Appearance, ResolvedAppearance } from '@/ui/types';

export type { Appearance, ResolvedAppearance };

export type UseAppearanceReturn = {
    appearance: Appearance;
    resolvedAppearance: ResolvedAppearance;
    updateAppearance: (value: Appearance) => void;
};

export function updateTheme(value: Appearance): void {
    if (typeof window === 'undefined') return;

    // A workspace theme can be made for one mode only (--theme-appearance).
    const forced = document.documentElement.dataset.themeAppearance;
    if (forced === 'dark' || forced === 'light') {
        document.documentElement.classList.toggle('dark', forced === 'dark');
        return;
    }

    if (value === 'system') {
        const systemTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
        document.documentElement.classList.toggle('dark', systemTheme === 'dark');
    } else {
        document.documentElement.classList.toggle('dark', value === 'dark');
    }
}

const setCookie = (name: string, value: string, days = 365) => {
    if (typeof document === 'undefined') return;
    const maxAge = days * 24 * 60 * 60;
    document.cookie = `${name}=${value};path=/;max-age=${maxAge};SameSite=Lax`;
};

const mediaQuery = () => (typeof window === 'undefined' ? null : window.matchMedia('(prefers-color-scheme: dark)'));

export const getStoredAppearance = (): Appearance | null => {
    if (typeof window === 'undefined') return null;
    try {
        return localStorage.getItem('appearance') as Appearance | null;
    } catch {
        return null;
    }
};

const prefersDark = (): boolean => (typeof window === 'undefined' ? false : window.matchMedia('(prefers-color-scheme: dark)').matches);

const handleSystemThemeChange = () => updateTheme(getStoredAppearance() || 'system');

let initialized = false;

export function initializeTheme(): void {
    if (typeof window === 'undefined' || initialized) return;
    initialized = true;
    updateTheme(getStoredAppearance() || 'system');
    mediaQuery()?.addEventListener('change', handleSystemThemeChange);
}

// One shared appearance value, like the module-level ref in Vue.
let appearance: Appearance = 'system';
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
};

export function useAppearance(): UseAppearanceReturn {
    const current = useSyncExternalStore(subscribe, () => appearance, () => 'system' as Appearance);

    useEffect(() => {
        const saved = getStoredAppearance();
        if (saved && saved !== appearance) {
            appearance = saved;
            queueMicrotask(() => listeners.forEach((l) => l()));
        }
    }, []);

    const resolvedAppearance: ResolvedAppearance = current === 'system' ? (prefersDark() ? 'dark' : 'light') : current;

    function updateAppearance(value: Appearance) {
        appearance = value;
        listeners.forEach((l) => l());
        try {
            localStorage.setItem('appearance', value);
        } catch {
            // private mode: the cookie still carries it
        }
        setCookie('appearance', value);
        updateTheme(value);
    }

    return { appearance: current, resolvedAppearance, updateAppearance };
}

export function useIsDark(): boolean {
    return useSyncExternalStore(
        (onChange) => {
            const observer = new MutationObserver(onChange);
            observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
            return () => observer.disconnect();
        },
        () => document.documentElement.classList.contains('dark'),
        () => false,
    );
}
