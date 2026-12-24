/** The admin's sidebar, search and lists, and the frames around the pages outside a workspace. */
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import { adminCommands } from '@/ui/components/admin/AdminSearch';
import { currentAdminPage, useAdminNav } from '@/ui/components/admin/adminNav';
import type { AdminNav } from '@/ui/components/admin/adminNav';
import AdminSidebar from '@/ui/components/admin/AdminSidebar';
import AdminTable, { searchIn } from '@/ui/components/admin/AdminTable';
import AccountLayout from '@/ui/layouts/AccountLayout';
import AdminLayout from '@/ui/layouts/AdminLayout';
import { useGroupedNav } from '@/ui/components/workspace/shell/groupedNav';
import { startsOnNewDesign } from '@/ui/lib/newDesign';

const page = vi.hoisted(() => ({ component: 'admin/users/Index', url: '/admin/users', props: {} as Record<string, unknown> }));

vi.mock('@/ui/lib/inertia', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/ui/lib/inertia')>();
    const { createElement: h } = await import('react');

    return {
        ...original,
        usePage: () => page,
        currentPage: () => page,
        Head: () => null,
        Link: ({ href, children, className, ...rest }: { href: string; children?: ReactNode; className?: string }) => h('a', { href, className, 'aria-current': (rest as Record<string, 'page' | undefined>)['aria-current'] }, children),
    };
});
vi.mock('@/ui/components/workspace/AccountMenu', () => ({ default: () => null }));
vi.mock('@/ui/components/workspace/CommandPalette', () => ({ default: () => null }));

const item = (key: string, label: string, extra: Record<string, unknown> = {}) => ({ key, label, icon: 'rocket', href: `/admin/${key}`, components: [`admin/${key}/*`], badge: null, external: false, ...extra });

beforeEach(() => {
    page.component = 'admin/users/Index';
    page.url = '/admin/users';
    page.props = {
        name: 'ServerOS',
        appUrl: '/',
        auth: { user: { dashboard_design: 'new' } },
        staff: { admin: true, sales: false },
        ticketsUnread: 3,
        adminNav: [
            { key: 'home', items: [item('overview', 'Overview'), item('tickets', 'Tickets', { badge: 'ticketsUnread' })] },
            { key: 'customers', items: [item('people', 'People', { href: '/admin/users', components: ['admin/users/*'] }), item('machines', 'Machines')] },
            { key: 'platform', items: [item('pulse', 'Pulse', { components: [], external: true })] },
            { key: 'tools', items: [item('mailbox', 'Mailbox', { href: 'https://mail.test', external: true })] },
        ],
    };
});

function nav(): AdminNav {
    let result: AdminNav | null = null;
    renderToStaticMarkup(
        createElement(function Probe() {
            result = useAdminNav();
            return null;
        }),
    );

    return result!;
}

test('home comes first without a heading, then each group, with the page you are on', () => {
    const { top, groups, tools, all } = nav();
    expect(top.map((leaf) => [leaf.key, leaf.badge])).toEqual([
        ['overview', null],
        ['tickets', 3],
    ]);
    expect(groups.map((group) => [group.label, group.items.map((leaf) => leaf.key)])).toEqual([
        ['Customers', ['people', 'machines']],
        ['Platform', ['pulse']],
    ]);
    expect(tools.map((leaf) => leaf.key)).toEqual(['mailbox']);
    expect(all.map((entry) => entry.leaf.key)).not.toContain('mailbox');
    expect(currentAdminPage(nav())).toMatchObject({ group: 'Customers', leaf: { key: 'people' } });
});

test('sales reps get one list with no headings and no tools', () => {
    page.props.staff = { admin: false, sales: true };
    const { top, groups, tools } = nav();
    expect(top.map((leaf) => leaf.key)).toEqual(['overview', 'tickets', 'people', 'machines', 'pulse']);
    expect([groups, tools]).toEqual([[], []]);
});

test('the sidebar shows every page, and with no pages still has the way back', () => {
    const html = renderToStaticMarkup(createElement(AdminSidebar));
    for (const text of ['Overview', 'Customers', 'People', 'Platform', 'Pulse', 'Mailbox, opens in a new tab', 'Back to your workspace']) expect(html).toContain(text);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).not.toContain('aria-expanded="false"');

    page.props.adminNav = null;
    expect(renderToStaticMarkup(createElement(AdminSidebar))).toContain('Back to your workspace');
});

test('search finds pages by name or heading, and opens the lists there are narrowed down', () => {
    const list = (query: string, found: Parameters<typeof adminCommands>[2] = null) => adminCommands(nav(), query, found).map((command) => command.href);

    expect(list('')).toEqual(['/admin/overview', '/admin/tickets', '/admin/users', '/admin/machines', '/admin/pulse']);
    // There is no Workspaces page here, so nothing offers to look there.
    expect(list('customers')).toEqual(['/admin/users', '/admin/machines', '/admin/users?q=customers', '/admin/machines?q=customers']);
    expect(list('mailb')).toEqual(['https://mail.test', '/admin/users?q=mailb', '/admin/machines?q=mailb']);

    const found = {
        people: [{ id: 4, name: 'ann', email: 'ann@example.com', avatar: null }],
        workspaces: [{ id: 5, name: 'Acme', slug: 'acme', owner: null }],
        machines: [{ id: 6, name: 'web 1', ip: null, workspace: 'Acme' }],
    };
    expect(list('a&b', found)).toEqual(['/admin/users/4', '/admin/workspaces/5', '/admin/machines?q=web%201', '/admin/users?q=a%26b', '/admin/machines?q=a%26b']);
    expect(adminCommands(nav(), 'a&b', found).slice(0, 3).map((command) => command.hint)).toEqual(['ann@example.com', 'acme', 'Acme']);
    expect(adminCommands(nav(), 'pulse', null)[0]).toMatchObject({ label: 'Pulse', external: true });
});

test('a list opens narrowed down to the address’s search', () => {
    const table = () =>
        renderToStaticMarkup(
            createElement(AdminTable<{ id: number; name: string }>, {
                rows: [
                    { id: 1, name: 'Ann' },
                    { id: 2, name: 'Bo' },
                ],
                filters: [
                    { value: 'all', label: 'All', test: () => true },
                    { value: 'none', label: 'None', test: () => false },
                ],
                searchText: (row) => row.name,
                placeholder: 'Search people',
                columns: 'md:grid-cols-2',
                headings: ['Name'],
                empty: 'Nobody yet.',
                row: (row) => row.name,
            }),
        );

    expect(table()).toContain('2 of 2');
    page.url = '/admin/users?q=ann';
    expect(table()).toContain('1 of 2');
    expect(table()).toContain('value="ann"');
    page.url = '/admin/users?q=zed';
    expect(table()).toContain('Nothing matches.');
    expect(searchIn('https://panel.test/admin/users?page=2')).toBe('');
});

test('the admin has the new frame on either design, with its heading and page as the breadcrumb', () => {
    page.props.auth = { user: { dashboard_design: null } };
    const html = renderToStaticMarkup(createElement(AdminLayout, null, 'the page'));
    expect(html).toContain('admin-shell');
    expect(html).toContain('Search pages, people and workspaces…');
    expect(html).toContain('id="dash-header-actions"');
    expect(html).toMatch(/aria-label="Breadcrumb".*Customers.*People.*the page/s);
});

test('the list of workspaces gets the new frame on the new dashboard, and the classic one on classic', () => {
    const html = renderToStaticMarkup(createElement(AccountLayout, null, 'the page'));
    expect(html).toContain('Search pages and workspaces…');
    expect(html).toContain('bg-surface-ground');

    page.props.auth = { user: { dashboard_design: null } };
    const classic = renderToStaticMarkup(createElement(AccountLayout, null, 'the page'));
    expect(classic).toContain('bg-(--ds-frame)');
    expect(classic).not.toContain('bg-surface-ground');
});

test('the first paint is in the new colours where the layout is', () => {
    const on = { user: { dashboard_design: 'new' } };
    const classic = { user: { dashboard_design: null } };
    expect(['workspace/Home', 'workspaces/Index', 'admin/users/Index', 'auth/Login', 'admin/Pulse'].map((name) => startsOnNewDesign(name, on))).toEqual([true, true, true, false, false]);
    expect(['workspace/Home', 'workspaces/Index', 'admin/users/Index'].map((name) => startsOnNewDesign(name, classic))).toEqual([false, false, true]);
    expect(startsOnNewDesign('workspaces/Index', undefined)).toBe(false);
});

test('the search on the list of workspaces has no workspace to list pages of, and still opens', () => {
    page.component = 'workspaces/Index';
    let nav: ReturnType<typeof useGroupedNav> | null = null;
    renderToStaticMarkup(
        createElement(function Probe() {
            nav = useGroupedNav();
            return null;
        }),
    );
    expect(nav).toEqual({ top: [], groups: [], more: [], setup: null, help: null });
});
