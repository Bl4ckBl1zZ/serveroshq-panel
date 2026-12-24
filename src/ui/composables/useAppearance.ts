/** resources/js/composables/useAppearance.ts */
import { useSyncExternalStore } from 'react';
import { validAppearance } from '@/appearance';
import { trans } from '@/ui/lib/i18n';
import { router, useSharedPage } from '@/ui/lib/inertia';
import { followStoredAppearance, savedAppearanceSync, storedWhileShown } from '@/ui/lib/savedAppearance';
import { toast } from '@/ui/lib/toast';
import { update } from '@/ui/routes/appearance-mode';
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
        return validAppearance(localStorage.getItem('appearance')) ?? appearance;
    } catch {
        return appearance;
    }
};

const prefersDark = (): boolean => (typeof window === 'undefined' ? false : window.matchMedia('(prefers-color-scheme: dark)').matches);

const handleSystemThemeChange = () => updateTheme(getStoredAppearance() || 'system');

let saving = 0;

export function initializeTheme(initial: Record<string, unknown>): void {
    appearance = validAppearance(document.documentElement.dataset.appearance) ?? 'system';
    appearance = getStoredAppearance() ?? appearance;
    let starting = true;
    // Compared with the mode this tab shows, not storage alone, which another tab may
    // have changed since: a tab that missed that change catches up on its next page.
    // What the person just picked stays until it has saved.
    const sync = savedAppearanceSync((mode) => {
        if (!saving && (starting || mode !== storedWhileShown(getStoredAppearance, () => appearance))) applyAppearance(mode);
    });
    const navigation = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
    sync(initial, navigation?.type !== 'back_forward');
    starting = false;
    updateTheme(appearance);
    router.on('navigate', (event) => sync(event.detail.page.props));
    router.on('success', (event) => sync(event.detail.page.props));
    followStoredAppearance((mode) => {
        if (!saving) showAppearance(mode);
    });
    mediaQuery()?.addEventListener('change', handleSystemThemeChange);
}

// One shared appearance value, like the module-level ref in Vue.
let appearance: Appearance = 'system';
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
};

/** Shows a mode in this tab without saving it: another tab already did. */
function showAppearance(value: Appearance) {
    appearance = value;
    listeners.forEach((l) => l());
    updateTheme(value);
}

function applyAppearance(value: Appearance) {
    showAppearance(value);
    try {
        localStorage.setItem('appearance', value);
    } catch {
        // Private mode: the cookie still carries it.
    }
    setCookie('appearance', value);
}

export function useAppearance(): UseAppearanceReturn {
    const { props } = useSharedPage();
    const current = useSyncExternalStore(subscribe, () => appearance, () => 'system' as Appearance);
    const resolvedAppearance: ResolvedAppearance = current === 'system' ? (prefersDark() ? 'dark' : 'light') : current;

    function updateAppearance(value: Appearance) {
        applyAppearance(value);
        if (!props.auth?.user || props.viewingAs) return;
        saving++;
        router.put(update.url(), { mode: value }, {
            only: ['auth'],
            preserveScroll: true,
            preserveState: true,
            onError: () => toast.error(trans('Couldn’t save that. Try again.')),
            onFinish: () => { saving--; },
        });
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
