/** The list of workspaces as a searchable table. */
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import Index, { matchingWorkspaces } from '@/ui/pages/workspaces/Index';

const props = vi.hoisted(() => ({ errors: {}, dashboardUrl: 'https://panel.test' }));

vi.mock('@/ui/lib/inertia', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/ui/lib/inertia')>();
    const { createElement: h } = await import('react');
    const page = { component: 'test', url: '/acme', props };

    return {
        ...original,
        usePage: () => page,
        currentPage: () => page,
        Head: () => null,
        Link: ({ href, children, className }: { href: string; children?: ReactNode; className?: string }) => h('a', { href, className, 'data-inertia': '' }, children),
    };
});

const workspace = (id: number, name: string, billing: Record<string, unknown>) => ({
    id,
    name,
    slug: name.toLowerCase(),
    url: `https://panel.test/${name.toLowerCase()}`,
    logoUrl: null,
    billing,
    switchUrl: `/switch/${id}`,
    role: id === 1 ? 'Owner' : null,
    machineCount: 2,
    memberCount: 3,
});
const list = [workspace(1, 'Acme', { active: true }), workspace(2, 'Beta', { active: true, onTrial: true }), workspace(3, 'Gamma', { active: false })];
const render = (workspaces: unknown[]): string => renderToStaticMarkup(createElement(Index, { workspaces } as unknown as Parameters<typeof Index>[0]));

test('each workspace is a row with its status, role and counts', () => {
    const html = render(list);
    for (const text of ['Search workspaces', 'Active', 'Trial', 'Needs billing', 'Owner', '3 workspaces', 'New workspace']) expect(html).toContain(text);
    expect(html).toContain('href="/switch/2"');
    expect(html.match(/<tr/g)).toHaveLength(4);
});

test('with none yet it asks for the first one', () => {
    const html = render([]);
    expect(html).toContain('Create a workspace');
    expect(html).not.toContain('<table');
});

test('search looks at the name and the address', () => {
    const names = (search: string) => matchingWorkspaces(list as unknown as Parameters<typeof matchingWorkspaces>[0], search).map((item) => item.name);
    expect(names(' BET ')).toEqual(['Beta']);
    expect(names('panel.test/gam')).toEqual(['Gamma']);
    expect(names('')).toHaveLength(3);
    expect(names('nothing')).toEqual([]);
});
