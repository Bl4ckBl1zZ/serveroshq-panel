/** The Services tables rendered on the server: sortable headers, and groups kept together in the sorted order. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import type { WorkspaceService } from '@/ui/components/machines/serviceFilters';

const props = { workspace: { slug: 'acme' }, workspaceAccess: { permissions: [] }, errors: {} };

vi.mock('@/ui/lib/inertia', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/ui/lib/inertia')>();
    const { createElement: h } = await import('react');
    const page = { component: 'workspace/Services', url: '/acme/services', props };

    return { ...original, usePage: () => page, currentPage: () => page, Head: () => null, Link: ({ href, children }: { href: string; children?: string }) => h('a', { href }, children) };
});

const service = (name: string, cpu: number | null, machine = 1): WorkspaceService =>
    ({ key: `docker:${name}`, name, kind: 'container', manager: 'docker', status: 'running', ports: [], details: {}, machine: { id: machine, name: `m${machine}` }, stat: cpu === null ? null : { cpu } }) as unknown as WorkspaceService;

const services = [service('alone', 30), service('gone', 90, 2), service('inner-low', 5), service('inner-high', 20), service('direct', 10), service('idle', null)];
const order = (html: string, names: string[]): string[] => [...names].sort((a, b) => html.indexOf(`>${a}<`) - html.indexOf(`>${b}<`));
const sorted = (html: string): string[] => [...html.matchAll(/aria-sort="(\w+)"/g)].map((match) => match[1]);

test('the Services page sorts groups by their sum, what they hold by the same column, and offline or blank last', async () => {
    const { default: Services } = await import('@/ui/pages/workspace/Services');
    const machine = (id: number, connection: string) => ({ id, name: `m${id}`, connection, scanned: true, scannedAt: 1, memoryBytes: null });
    const html = renderToStaticMarkup(
        createElement(Services, {
            workspace: { slug: 'acme' },
            services,
            groups: [
                { id: 1, name: 'Outer', services: ['machine:1:docker:direct'], groups: [2] },
                { id: 2, name: 'Inner', services: ['machine:1:docker:inner-low', 'machine:1:docker:inner-high'], groups: [] },
            ],
            machines: [machine(1, 'online'), machine(2, 'offline')],
            templates: [],
            deployEnabled: false,
            deploys: [],
            adopts: [],
            externals: [],
        } as unknown as Parameters<typeof Services>[0]),
    );

    const names = ['Outer', 'Inner', 'inner-high', 'inner-low', 'direct', 'alone', 'gone', 'idle'];
    for (const name of names) expect(html).toContain(`>${name}<`);
    expect(order(html, [...names].reverse())).toEqual(names);
    // Service, Status, CPU, Memory, Ports: Machine and Actions aren't sortable.
    expect(sorted(html)).toEqual(['none', 'none', 'descending', 'none', 'none']);
});

test('a machine’s Services tab sorts groups by their sum and marks the sorted column', async () => {
    const { default: ServicesTable } = await import('@/ui/components/machines/ServicesTable');
    const html = renderToStaticMarkup(
        createElement(ServicesTable, {
            services: services.filter((item) => item.machine.id === 1),
            stats: Object.fromEntries(services.flatMap((item) => (item.stat ? [[item.key, item.stat]] : []))),
            machineId: 1,
            // Saved with the lighter group first: the heavier one has to move up.
            groups: [
                { id: 1, name: 'Light', services: ['docker:direct', 'docker:inner-low'] },
                { id: 2, name: 'Heavy', services: ['docker:inner-high'] },
            ],
        }),
    );

    expect(order(html, ['idle', 'alone', 'Light', 'Heavy'])).toEqual(['Heavy', 'Light', 'alone', 'idle']);
    expect(sorted(html)).toEqual(['none', 'none', 'descending', 'none', 'none', 'none']);
    // Phones get no column headers: `hidden` has to survive next to the columns' own `grid`.
    expect(html).toMatch(/class="[^"]*ds-tile-head hidden [^"]*md:grid"/);
});
