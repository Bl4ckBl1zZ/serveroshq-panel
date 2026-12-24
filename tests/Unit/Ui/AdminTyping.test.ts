/** What the admin's lists and search do as you type. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installDom } from '../../js/dom';

const window = installDom();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement, Element: window.Element, Node: window.Node, NodeFilter: window.NodeFilter, CustomEvent: window.CustomEvent, Event: window.Event, KeyboardEvent: window.KeyboardEvent, MutationObserver: window.MutationObserver, getComputedStyle: window.getComputedStyle });

const page = vi.hoisted(() => ({ component: 'admin/users/Index', url: '/admin/users', props: {} as Record<string, unknown> }));
const visit = vi.hoisted(() => vi.fn());
vi.mock('@/ui/lib/inertia', () => ({ usePage: () => page, router: { on: () => () => {}, visit }, Link: () => null }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: AdminTable } = await import('@/ui/components/admin/AdminTable');
const { default: AdminSearch } = await import('@/ui/components/admin/AdminSearch');

const box = document.body.appendChild(document.createElement('div'));
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
    window.history.replaceState({ page: 'kept' }, '', '/admin/users?tab=1');
    root = createRoot(box);
});
afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

async function type(value: string): Promise<void> {
    const input = document.querySelector('input')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
}

test('a list keeps its search in the address, beside what is already there', async () => {
    const table = createElement(AdminTable<{ id: number; name: string }>, {
        rows: [
            { id: 1, name: 'Ann' },
            { id: 2, name: 'Bo' },
        ],
        filters: [{ value: 'all', label: 'All', test: () => true }],
        searchText: (row) => row.name,
        placeholder: 'Search people',
        columns: '',
        headings: ['Name'],
        empty: 'Nobody yet.',
        row: (row) => row.name,
    });
    await act(async () => root.render(table));
    await type(' bo ');
    expect(window.location.search).toBe('?tab=1&q=bo');
    expect(window.history.state).toEqual({ page: 'kept' });
    expect(box.textContent).toContain('1 of 2');

    await type(' ');
    expect(window.location.search).toBe('?tab=1');
    expect(box.textContent).toContain('2 of 2');
});

test('the search asks once typing pauses, and drops an answer to an older question', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const answers: Record<string, (name: string) => void> = {};
    const fetching = vi.fn(
        (url: string) =>
            new Promise((resolve) => {
                answers[url] = (name) => resolve({ ok: true, json: async () => ({ people: [{ id: 7, name, email: `${name}@example.com`, avatar: null }], workspaces: [], machines: [] }) });
            }),
    );
    vi.stubGlobal('fetch', fetching);
    page.props = { staff: { admin: true, sales: false }, adminNav: [], adminSearch: '/admin/find' };
    const close = vi.fn();
    await act(async () => root.render(createElement(AdminSearch, { open: true, onOpenChange: close })));

    await type('a');
    await act(async () => vi.advanceTimersByTime(200));
    expect(fetching).not.toHaveBeenCalled();

    await type('an');
    await type('ann');
    await act(async () => vi.advanceTimersByTime(200));
    expect(fetching.mock.calls.map(([url]) => url)).toEqual(['/admin/find?q=ann']);

    await type('anna');
    await act(async () => vi.advanceTimersByTime(200));
    await act(async () => answers['/admin/find?q=anna']('anna'));
    await act(async () => answers['/admin/find?q=ann']('older'));
    expect(document.body.textContent).toContain('anna@example.com');
    expect(document.body.textContent).not.toContain('older');

    await act(async () => {
        document.querySelector('input')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(close).toHaveBeenCalledWith(false);
    expect(visit).toHaveBeenCalledWith('/admin/users/7');
});
