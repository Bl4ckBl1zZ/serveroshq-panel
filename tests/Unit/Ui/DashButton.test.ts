/** A dashboard button's link: Inertia's Link for the panel's own pages, plain anchors for the rest. */
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import DashButton from '@/ui/components/dash/DashButton';

const props = vi.hoisted(() => ({ errors: {} }));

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

const render = (href: string, external = false): string => renderToStaticMarkup(createElement(DashButton, { href, external, label: 'Talk to us' }));

test('mail and phone links are plain anchors in the same tab', () => {
    for (const href of ['mailto:sales@example.com', 'MAILTO:sales@example.com', 'tel:+15550100']) {
        const html = render(href);
        expect(html).toContain(`href="${href}"`);
        expect(html).not.toContain('data-inertia');
        expect(html).not.toContain('target=');
    }
});

test('the panel’s pages go through Inertia, and external links open a new tab', () => {
    expect(render('/acme/billing')).toContain('data-inertia');
    expect(render('https://example.com', true)).toContain('target="_blank" rel="noopener"');
});
