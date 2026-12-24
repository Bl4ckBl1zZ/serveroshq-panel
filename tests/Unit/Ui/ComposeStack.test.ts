/** A Compose stack's menu on the Services page: what it acts on, and when it's there. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { WorkspaceService } from '@/ui/components/machines/serviceFilters';
import { removeBody, removeTargets, stackServices } from '@/ui/components/services/composeStack';
import ServiceListGroupRow from '@/ui/components/services/ServiceListGroupRow';

const service = (name: string, origin: string, machine = 1, project: string | null = 'shop'): WorkspaceService =>
    ({ key: `docker:${name}`, name, origin, status: 'running', ports: [], stat: null, details: { compose_project: project }, machine: { id: machine, name: `m${machine}` } }) as unknown as WorkspaceService;

test('the menu acts on the whole stack on its machine, also what the page filters out', () => {
    const web = service('web', 'created');
    const db = service('db', 'created');
    const all = [web, db, service('web', 'created', 2), service('other', 'created', 1, 'blog')];
    expect(stackServices([web], all)).toEqual([web, db]);
});

test('a stack ServerOS deployed gets one remove, one set up by hand a remove for each container', () => {
    const [web, db] = [service('web', 'created'), service('db', 'created')];
    expect(removeTargets([web, db])).toEqual([web]);
    const [found, other] = [service('found', 'discovered'), service('other', 'discovered')];
    expect(removeTargets([found, other])).toEqual([found, other]);
    expect(removeTargets([found, web, db])).toEqual([web, found]);
});

test('volumes are deleted only when ticked, and twice for containers ServerOS didn’t create', () => {
    expect(removeBody(service('web', 'created'), false, false)).toEqual({ action: 'remove', confirm: 'web', delete_data: false, delete_adopted_volumes: false });
    expect(removeBody(service('web', 'created'), true, true)).toMatchObject({ delete_data: true, delete_adopted_volumes: false });
    expect(removeBody(service('found', 'discovered'), true, true)).toMatchObject({ delete_data: true, delete_adopted_volumes: true });
    expect(removeBody(service('found', 'discovered'), true, false)).toMatchObject({ delete_data: true, delete_adopted_volumes: false });
});

test('the stack’s row has a menu for people who can control it, while its machine is reachable', () => {
    const row = (connection: string, onAction?: () => void): string =>
        renderToStaticMarkup(
            createElement(ServiceListGroupRow, {
                name: 'shop',
                kind: 'stack',
                services: [service('web', 'created'), service('db', 'created')],
                machine: { id: 1, name: 'm1', connection, scanned: true, scannedAt: 1, memoryBytes: null },
                open: false,
                onAction,
            }),
        );
    expect(row('online', () => {})).toContain('Actions for shop');
    expect(row('online')).not.toContain('Actions for shop');
    expect(row('offline', () => {})).not.toContain('Actions for shop');
});
