/** The sidebar's rows: links to pages, and Ask AI's button. */
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import AppSidebar from '@/ui/components/workspace/shell/AppSidebar';
import SidebarItem from '@/ui/components/workspace/shell/SidebarItem';

const props = vi.hoisted(() => ({ errors: {}, name: 'ServerOS', appUrl: '/', workspace: null as { slug: string } | null }));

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
vi.mock('@/ui/components/workspace/workspaceNav', () => ({ useWorkspaceNav: () => [], openGroupFor: () => null }));
vi.mock('@/ui/components/workspace/AccountMenu', () => ({ default: () => null }));
vi.mock('@/ui/components/workspace/shell/SidebarNewDashboard', () => ({ default: () => null }));

test('a row without an address is a button that says whether it’s open', () => {
    const html = renderToStaticMarkup(createElement(SidebarItem, { label: 'Ask AI', icon: 'sparkle-fill', current: true, expanded: true }));
    expect(html).toContain('<button type="button"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toContain('aria-current');

    const link = renderToStaticMarkup(createElement(SidebarItem, { label: 'Docs', icon: 'sparkle-fill', href: '/docs', current: true }));
    expect(link).toContain('href="/docs"');
    expect(link).not.toContain('<button');
});

test('Ask AI is in the sidebar inside a workspace only', () => {
    expect(renderToStaticMarkup(createElement(AppSidebar))).not.toContain('sidebar-ask-ai');
    props.workspace = { slug: 'acme' };
    const html = renderToStaticMarkup(createElement(AppSidebar));
    expect(html).toContain('data-test="sidebar-ask-ai"');
    expect(html).toContain('Ask AI');
});
