import { afterEach, expect, test, vi } from 'vitest';
import { installDom } from '../../js/dom';

const window = installDom();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, localStorage: window.localStorage });

const page = vi.hoisted(() => ({ props: {} as Record<string, unknown>, component: 'workspace/Home', url: '/acme' }));
vi.mock('@/ui/lib/inertia', () => ({ usePage: () => page, router: { on: () => () => {} }, Link: () => null }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: SubscriptionBanner } = await import('@/ui/components/workspace/SubscriptionBanner');

const box = document.body.appendChild(document.createElement('div'));
let root = createRoot(box);
const show = async (notice: Record<string, unknown>) => {
    page.props = { workspace: { id: 1, slug: 'acme', billing: { selfHosted: true } }, workspaceNotice: { text: 'A notice', action: 'Look', href: 'https://example.com', ...notice } };
    await act(async () => root.unmount());
    root = createRoot(box);
    await act(async () => root.render(createElement(SubscriptionBanner)));
};

afterEach(() => vi.useRealTimers());

test('a package’s notice stays unless it says for how long it can be hidden', async () => {
    await show({});
    expect(box.textContent).toContain('A notice');
    expect(box.querySelector('button')).toBeNull();
    expect(box.querySelector('a')!.hasAttribute('target')).toBe(false);
});

test('a notice that can be hidden goes for its days, then comes back', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T10:00:00Z') });
    const notice = { tone: 'calm', newTab: true, dismiss: { key: 'offer', days: 30 } };
    await show(notice);
    expect(box.querySelector('a')!.target).toBe('_blank');
    await act(async () => box.querySelector('button')!.click());
    expect(box.textContent).toBe('');

    vi.setSystemTime(new Date('2026-12-30T10:00:00Z'));
    await show(notice);
    expect(box.textContent).toBe('');

    // Another key was never hidden.
    await show({ ...notice, dismiss: { key: 'other', days: 30 } });
    expect(box.textContent).toContain('A notice');
});
