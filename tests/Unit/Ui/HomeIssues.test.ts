/** Home's Needs attention rows. */
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import HomeIssues from '@/ui/components/home/HomeIssues';
import type { HealthIssue } from '@/ui/lib/healthIssues';

const props = vi.hoisted(() => ({ errors: {}, workspace: { slug: 'acme', url: 'https://panel.test/acme' }, workspaceBase: '/acme' }));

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

test('a row opens its page', () => {
    const issue = { id: 'a', severity: 'critical', title: 'Disk is full', detail: '98% used', href: '/acme/machines/1', action: 'Open', since: null } as unknown as HealthIssue;
    const html = renderToStaticMarkup(createElement(HomeIssues, { issues: [issue], canDismiss: false }));
    const row = html.slice(html.indexOf('<li'), html.indexOf('98% used'));
    expect(row).toContain('<a href="/acme/machines/1"');
    expect(row).toContain('after:inset-0');
    expect(row).not.toContain('<button');
});
