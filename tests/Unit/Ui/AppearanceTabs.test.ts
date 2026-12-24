/**
 * The tab cases of tests/js/saved-appearance.test.mjs. Each tab here is its own copy of
 * useAppearance with its own window and document, over one shared localStorage, so they run
 * what a page runs: initializeTheme.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

type Listener = (event: { detail: { page: { props: Record<string, unknown> } } }) => void;

const inertia = vi.hoisted(() => ({ on: null as unknown as (name: string, listener: unknown) => void, put: vi.fn() }));
vi.mock('@/ui/lib/inertia', () => ({
    router: { on: (name: string, listener: unknown) => inertia.on(name, listener), put: inertia.put },
    useSharedPage: () => ({ props: { auth: { user: { id: 1 } } } }),
}));
// updateAppearance comes from the hook, called outside a component here.
vi.mock('react', async (original) => ({
    ...(await original<typeof import('react')>()),
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));

const page = (mode: string | null, version: number, id = 1) => ({ auth: { user: { id, appearance: mode, appearance_version: version } } });
const viewingAs = (props: Record<string, unknown>) => ({ ...props, viewingAs: { name: 'Sam' } });

const storage = new Map<string, string>();
let tabs: Tab[] = [];
let queue: { tab: Tab; key: string }[] = [];

interface Tab {
    window: EventTarget;
    /** The mode the tab shows: what the settings and the account menu read. */
    shown: () => string;
    dark: () => boolean;
    /** The modes it wrote to storage. */
    writes: string[];
    heard: number;
    visit: (name: 'navigate' | 'success', props: Record<string, unknown>) => void;
    pick: (mode: 'light' | 'dark' | 'system') => void;
    /** Its last save came back from the server. */
    saved: () => void;
}

async function openTab(initial: Record<string, unknown>): Promise<Tab> {
    const classes = new Set<string>();
    const listeners: Record<string, Listener[]> = {};
    const window = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false, addEventListener: () => {} }) });
    const document = {
        documentElement: {
            dataset: {},
            classList: { toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)) },
        },
        cookie: '',
    };
    const writes: string[] = [];
    const localStorage = {
        getItem: (key: string) => storage.get(key) ?? null,
        // The browser queues an event for every other tab, and none when the value stays the same.
        setItem: (key: string, value: string) => {
            if (key === 'appearance') writes.push(value);
            if (storage.get(key) === value) return;
            storage.set(key, value);
            tabs.filter((other) => other !== tab).forEach((other) => queue.push({ tab: other, key }));
        },
    };
    const inside = <T>(run: () => T): T => {
        vi.stubGlobal('window', window);
        vi.stubGlobal('document', document);
        vi.stubGlobal('localStorage', localStorage);
        inertia.on = (name, listener) => void (listeners[name] ??= []).push(listener as Listener);
        return run();
    };
    let saves: (() => void)[] = [];

    vi.resetModules();
    const { initializeTheme, useAppearance } = await import('@/ui/composables/useAppearance');
    const dispatch = window.dispatchEvent.bind(window);
    window.dispatchEvent = (event) => inside(() => dispatch(event));

    const tab: Tab = {
        window,
        shown: () => inside(() => useAppearance().appearance),
        dark: () => classes.has('dark'),
        writes,
        heard: 0,
        visit: (name, props) => inside(() => listeners[name].forEach((listener) => listener({ detail: { page: { props } } }))),
        pick: (mode) =>
            inside(() => {
                inertia.put.mockImplementation((_url, _data, options: { onFinish: () => void }) => saves.push(options.onFinish));
                useAppearance().updateAppearance(mode);
            }),
        saved: () => {
            saves.forEach((finish) => finish());
            saves = [];
        },
    };
    inside(() => initializeTheme(initial));
    writes.length = 0;
    tabs.push(tab);
    return tab;
}

const hear = (tab: Tab, key: string | null, newValue: string | null = null) => {
    tab.heard++;
    tab.window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
};

/** Handles the queued events and says whether it ran out of them (it gives up on a loop). */
function deliverEvents(limit = 40): boolean {
    for (let n = 0; queue.length > 0 && n < limit; n++) {
        const { tab, key } = queue.shift()!;
        hear(tab, key, storage.get(key));
    }
    return queue.length === 0;
}

/** Another tab saved a mode, and this one hears it. */
function otherTabSaves(tab: Tab, mode: string) {
    storage.set('appearance', mode);
    hear(tab, 'appearance', mode);
}

beforeEach(() => {
    storage.clear();
    tabs = [];
    queue = [];
});
afterEach(() => { vi.unstubAllGlobals(); });

test('a second tab shows the mode that another tab saved, without a new page', async () => {
    const tab = await openTab(page('light', 1));
    otherTabSaves(tab, 'dark');
    expect(tab.shown()).toBe('dark');
    expect(tab.dark()).toBe(true);

    // The page that save brings later is the mode the tab shows already.
    tab.visit('success', page('dark', 2));
    expect(tab.shown()).toBe('dark');

    otherTabSaves(tab, 'system');
    expect(tab.shown()).toBe('system');
    expect(tab.dark()).toBe(false);
    expect(tab.writes).toEqual([]);
});

test('only a stored light, dark or system mode moves a second tab', async () => {
    const tab = await openTab(page('light', 1));
    storage.set('appearance', 'dark');
    hear(tab, 'appearance-newest:1', 'dark');
    hear(tab, null);
    expect(tab.shown()).toBe('light');

    storage.set('appearance', 'purple');
    hear(tab, 'appearance', 'dark');
    storage.delete('appearance');
    hear(tab, 'appearance');
    expect(tab.shown()).toBe('light');
    expect(tab.writes).toEqual([]);
});

test('a tab stops following when told to, and blocked storage gives it nothing to follow', async () => {
    const { followStoredAppearance } = await import('@/ui/lib/savedAppearance');
    const window = new EventTarget();
    const getItem = vi.fn((): string => 'dark');
    vi.stubGlobal('window', window);
    vi.stubGlobal('localStorage', { getItem });
    const show = vi.fn();
    const stop = followStoredAppearance(show);
    const event = () => window.dispatchEvent(Object.assign(new Event('storage'), { key: 'appearance' }));

    event();
    expect(show.mock.calls).toEqual([['dark']]);
    getItem.mockImplementation(() => { throw new Error('blocked'); });
    event();
    getItem.mockImplementation(() => 'light');
    stop();
    event();
    expect(show).toHaveBeenCalledTimes(1);
});

test('staff viewing as someone follow their own browser’s mode and write nothing', async () => {
    const tab = await openTab(viewingAs(page('light', 5, 77)));
    otherTabSaves(tab, 'dark');
    expect(tab.shown()).toBe('dark');
    expect([...storage.keys()]).toEqual(['appearance']);
    expect(tab.writes).toEqual([]);
});

test('a tab that dropped another tab’s save while its own was in flight catches up on its next page', async () => {
    const tab = await openTab(page('light', 1));
    tab.pick('dark');

    // It hears the other tab's save and keeps its own pick until it has saved.
    otherTabSaves(tab, 'light');
    expect(tab.shown()).toBe('dark');
    tab.visit('success', page('light', 3));
    tab.saved();
    expect(tab.shown()).toBe('dark');

    // The next page equals what storage holds, but not what the tab shows.
    tab.visit('navigate', page('light', 3));
    expect(tab.shown()).toBe('light');
    expect(tab.dark()).toBe(false);
});

test('a tab that never heard another tab’s save catches up on its next page', async () => {
    const tab = await openTab(page('light', 1));
    storage.set('appearance', 'dark');
    tab.visit('navigate', page('dark', 2));
    expect(tab.shown()).toBe('dark');
    expect(tab.writes).toEqual(['dark']);

    // Once it shows the saved mode, more pages leave it alone.
    tab.visit('success', page('dark', 2));
    expect(tab.writes).toEqual(['dark']);
});

test('a page with the mode the tab shows puts storage right when it holds another', async () => {
    const tab = await openTab(page('light', 1));
    storage.set('appearance', 'dark');
    tab.visit('navigate', page('light', 1));
    expect(tab.shown()).toBe('light');
    expect(storage.get('appearance')).toBe('light');
});

test('a background tab that gets queued changes ends on what storage holds and writes nothing back', async () => {
    const a = await openTab(page('light', 1));
    const b = await openTab(page('light', 1));
    hear(b, 'appearance', 'dark');
    hear(b, 'appearance', 'light');
    expect(deliverEvents()).toBe(true);

    expect(b.shown()).toBe('light');
    expect(b.writes).toEqual([]);
    expect(storage.get('appearance')).toBe('light');
    expect(a.heard).toBe(0);
    expect(a.shown()).toBe('light');
});

test('an event that is older than what storage holds can’t move a tab off the stored mode', async () => {
    const tab = await openTab(page('light', 1));
    hear(tab, 'appearance', 'dark');
    expect(tab.shown()).toBe('light');
    expect(tab.writes).toEqual([]);
});

test('two View as tabs that change the mode quickly settle without a save guard', async () => {
    storage.set('appearance', 'light');
    const a = await openTab(viewingAs(page('light', 5, 77)));
    const b = await openTab(viewingAs(page('light', 5, 77)));
    // Nothing is saving on the server while viewing as someone, so each pick applies.
    a.pick('dark');
    a.pick('light');
    a.saved();
    expect(deliverEvents()).toBe(true);

    expect(a.shown()).toBe('light');
    expect(b.shown()).toBe('light');
    expect(b.heard).toBe(2);
    expect(b.writes).toEqual([]);
    expect(a.heard).toBe(0);
    expect([...storage.keys()]).toEqual(['appearance']);
});
