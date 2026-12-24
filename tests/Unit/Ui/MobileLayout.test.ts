/** The phone layout's parts: which tab lights up, pull to refresh, the offline line and closing a sheet by its handle. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { GroupedNav, NavLeaf } from '@/ui/components/workspace/shell/groupedNav';
import { installDom } from '../../js/dom';

const inertia = vi.hoisted(() => ({ reload: vi.fn(), listeners: {} as Record<string, () => void> }));
vi.mock('@/ui/lib/inertia', async (original) => ({
    ...(await original<typeof import('@/ui/lib/inertia')>()),
    router: {
        reload: inertia.reload,
        on: (name: string, listener: () => void) => {
            inertia.listeners[name] = listener;
            return () => delete inertia.listeners[name];
        },
    },
}));

const window = installDom();
// Inertia's client asks for this as it loads; jsdom doesn't have it.
Object.assign(window.performance, { getEntriesByType: () => [] });
for (const name of ['HTMLElement', 'Element', 'Node', 'NodeFilter', 'MutationObserver', 'CustomEvent', 'getComputedStyle', 'HTMLInputElement', 'HTMLSelectElement'] as const) {
    vi.stubGlobal(name, (window as unknown as Record<string, unknown>)[name]);
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement, useRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { mobileTabs } = await import('@/ui/components/workspace/shell/mobile/mobileTabs');
const { usePullToRefresh } = await import('@/ui/components/workspace/shell/mobile/usePullToRefresh');
const { default: ConnectionBar } = await import('@/ui/components/workspace/shell/mobile/ConnectionBar');
const { Dialog, DialogContent, DialogDescription, DialogTitle } = await import('@/ui/components/ui/dialog');

const box = document.body.appendChild(document.createElement('div'));
let root = createRoot(box);

beforeEach(() => {
    root = createRoot(box);
    vi.useFakeTimers();
});

afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    inertia.reload.mockReset();
});

function touch(el: Element, type: string, x = 0, y = 0): Event {
    const event = Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), { touches: [{ clientX: x, clientY: y }] });
    act(() => void el.dispatchEvent(event));
    return event;
}

const leaf = (key: string, current = false): NavLeaf => ({ key, label: key, icon: 'home-fill' as NavLeaf['icon'], href: `/${key}`, current });
const nav = (on: string): GroupedNav => ({
    top: [leaf('home', on === 'home'), leaf('projects', on === 'projects')],
    groups: [
        { key: 'servers', label: 'Servers', items: [leaf('machines', on === 'machines'), leaf('backups', on === 'backups')] },
        { key: 'deploy', label: 'Deploy', items: [leaf('deployments', on === 'deployments'), leaf('workflows', on === 'workflows')] },
        { key: 'observe', label: 'Observe', items: [leaf('logs', on === 'logs'), leaf('activity', on === 'activity')] },
    ],
    more: [leaf('settings', on === 'settings')],
    setup: null,
    help: null,
});

test.each([
    ['home', 'home'],
    ['backups', 'machines'],
    ['workflows', 'deployments'],
    ['activity', 'activity'],
    ['logs', 'more'],
    ['projects', 'more'],
    ['settings', 'more'],
])('on %s the %s tab is lit, and only that one', (page, tab) => {
    const tabs = mobileTabs(nav(page));

    expect(tabs.map((entry) => entry.key)).toEqual(['home', 'machines', 'deployments', 'activity', 'more']);
    expect(tabs.filter((entry) => entry.current).map((entry) => entry.key)).toEqual([tab]);
    expect(tabs.at(-1)!.href).toBeNull();
});

function Page({ enabled }: { enabled: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    const pull = usePullToRefresh(ref, enabled);
    return createElement('div', { ref, 'data-distance': pull.distance, 'data-refreshing': pull.refreshing, 'data-dragging': pull.dragging });
}

const showPage = (enabled = true) => {
    act(() => root.render(createElement(Page, { enabled })));
    return box.firstElementChild as HTMLDivElement;
};

test('pulling the page past the line reloads it, and it rests open until the reload is done', () => {
    const page = showPage();

    touch(page, 'touchstart', 0, 100);
    expect(touch(page, 'touchmove', 0, 300).defaultPrevented).toBe(true);
    expect(page.dataset).toMatchObject({ distance: '96', dragging: 'true' });
    touch(page, 'touchend');
    expect(inertia.reload).toHaveBeenCalledOnce();
    expect(page.dataset).toMatchObject({ distance: '52', refreshing: 'true', dragging: 'false' });

    act(() => inertia.reload.mock.calls[0][0].onFinish());
    expect(page.dataset.refreshing).toBe('true');
    act(() => void vi.advanceTimersByTime(450));
    expect(page.dataset).toMatchObject({ distance: '0', refreshing: 'false' });
});

test('a short pull springs back, and sideways drags, scrolled pages and the layout turned off are left alone', () => {
    let page = showPage();

    touch(page, 'touchstart', 0, 100);
    touch(page, 'touchmove', 0, 200);
    expect(page.dataset.distance).toBe('50');
    touch(page, 'touchend');
    expect(page.dataset.distance).toBe('0');

    touch(page, 'touchstart', 0, 100);
    expect(touch(page, 'touchmove', 200, 180).defaultPrevented).toBe(false);
    touch(page, 'touchmove', 0, 400);
    touch(page, 'touchend');

    page.scrollTop = 10;
    touch(page, 'touchstart', 0, 100);
    expect(touch(page, 'touchmove', 0, 400).defaultPrevented).toBe(false);
    touch(page, 'touchend');
    page.scrollTop = 0;

    page = showPage(false);
    touch(page, 'touchstart', 0, 100);
    expect(touch(page, 'touchmove', 0, 400).defaultPrevented).toBe(false);
    touch(page, 'touchend');

    expect(page.dataset.distance).toBe('0');
    expect(inertia.reload).not.toHaveBeenCalled();
});

test('the line says when the panel can’t be reached, and reloads the page once the connection is back', () => {
    act(() => root.render(createElement(ConnectionBar)));
    expect(box.querySelector('p')).toBeNull();

    act(() => inertia.listeners.networkError());
    expect(box.querySelector('[data-test="connection-offline"]')!.textContent).toContain('You’re offline. Showing what you saw at');

    act(() => void window.dispatchEvent(new window.Event('online')));
    expect(inertia.reload).toHaveBeenCalledOnce();
    expect(box.textContent).toBe('Back online');
    act(() => void vi.advanceTimersByTime(2400));
    expect(box.querySelector('p')).toBeNull();

    // A page that loads after a failed request brings it back too, without another reload.
    act(() => inertia.listeners.networkError());
    act(() => inertia.listeners.success());
    expect(box.textContent).toBe('Back online');
    expect(inertia.reload).toHaveBeenCalledOnce();
});

test('dragging a dialog’s handle far enough closes it, and a small drag springs back', () => {
    const onOpenChange = vi.fn();
    act(() =>
        root.render(
            createElement(
                Dialog,
                { open: true, onOpenChange },
                createElement(DialogContent, null, createElement(DialogTitle, null, 'Rename'), createElement(DialogDescription, null, 'A new name')),
            ),
        ),
    );
    const sheet = document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!;
    const handle = sheet.querySelector('[data-slot="dialog-grab"]')!;

    touch(handle, 'touchstart', 0, 100);
    touch(handle, 'touchmove', 0, 130);
    expect(sheet.style.transform).toBe('translateY(30px)');
    touch(handle, 'touchend');
    act(() => void vi.advanceTimersByTime(1000));
    expect(sheet.style.transform).toBe('');
    expect(onOpenChange).not.toHaveBeenCalled();

    touch(handle, 'touchstart', 0, 100);
    touch(handle, 'touchmove', 0, 300);
    touch(handle, 'touchend');
    act(() => void vi.advanceTimersByTime(190));
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});
