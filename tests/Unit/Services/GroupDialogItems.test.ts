import { expect, test } from 'vitest';
import type { Service } from '@/ui/components/machines/serviceFormat';
import { memberKey, serviceGroupItems, workspaceGroupItems } from '@/ui/components/services/groupDialogItems';
import { groupTree } from '@/ui/components/services/groupTree';

function service(fields: Partial<Service> & { key: string; name: string }): Service {
    return { manager: 'docker', kind: 'container', ports: [], status: 'running', ...fields } as Service;
}

const web = service({ key: 'docker:web', name: 'web', ports: [80, 443] });
const api = service({ key: 'docker:api-1', name: 'api', app: 'api' });
const cache = service({ key: 'docker:cache', name: 'cache', label: 'Redis' });

test('an app is named by its app, anything else by its key', () => {
    expect(memberKey(web)).toBe('docker:web');
    expect(memberKey(api)).toBe('app:api');
});

test('lists the services by name, with the group each one is in', () => {
    const groups = [
        { id: 1, name: 'Front', services: ['docker:web'] },
        // A group may name an app by its container's key.
        { id: 2, name: 'Back', services: ['docker:api-1'] },
    ];

    expect(serviceGroupItems([web, cache, api], groups)).toEqual([
        { id: 'app:api', label: 'api', detail: 'docker · container', groupName: 'Back' },
        { id: 'docker:cache', label: 'Redis', detail: 'docker · container', groupName: null },
        { id: 'docker:web', label: 'web', detail: 'docker · container · :80 :443', groupName: 'Front' },
    ]);
});

test('the group being edited is not named as another group', () => {
    const items = serviceGroupItems([web], [{ id: 1, name: 'Front', services: ['docker:web'] }], 1);

    expect(items[0].groupName).toBeNull();
});

const onWeb = (fields: Partial<Service> & { key: string; name: string }) => ({ ...service(fields), machine: { id: 7, name: 'web-1' } });
const onDb = (fields: Partial<Service> & { key: string; name: string }) => ({ ...service(fields), machine: { id: 8, name: 'db-1' } });
const railway = { id: 3, name: 'Shop API', kind: 'app', provider: 'Railway' };

test('the Services page dialog lists every machine’s services, then the external ones', () => {
    const groups = [{ id: 1, name: 'Shop', services: ['machine:8:docker:pg', 'external:3', 'machine:7:docker:api-1'] }];
    const items = workspaceGroupItems([onWeb({ key: 'docker:api-1', name: 'api', app: 'api' }), onDb({ key: 'docker:pg', name: 'pg' })], [railway], groups);

    expect(items).toEqual([
        { id: 'machine:8:docker:pg', label: 'pg', detail: 'db-1 · docker · container', groupName: 'Shop' },
        // An app's container key in a group still counts for the app.
        { id: 'machine:7:app:api', label: 'api', detail: 'web-1 · docker · container', groupName: 'Shop' },
        { id: 'external:3', label: 'Shop API', detail: 'External · Railway · app', groupName: 'Shop' },
    ]);
    expect(workspaceGroupItems([], [railway], groups, 1)[0].groupName).toBeNull();
});

test('the group tree puts each service and external service in the group that lists it', () => {
    const web = onWeb({ key: 'docker:web', name: 'web' });
    const api = onWeb({ key: 'docker:api-1', name: 'api', app: 'api' });
    const pg = onDb({ key: 'docker:web', name: 'pg' });
    const groups = [
        { id: 1, name: 'Shop', services: ['machine:7:docker:web', 'external:3'], groups: [2] },
        { id: 2, name: 'Data', services: ['machine:8:docker:web', 'machine:7:app:api'] },
        { id: 3, name: 'Empty', services: [] },
    ];
    const tree = groupTree(groups, [web, api, pg], [railway, { id: 4, name: 'Mail', kind: 'email', provider: null }]);

    expect(tree.top).toEqual([1, 3]);
    expect(tree.children.get(1)).toEqual([2]);
    // The same key on two machines are two services.
    expect(tree.services.get(1)).toEqual([web]);
    expect(tree.services.get(2)).toEqual([api, pg]);
    expect(tree.externals.get(1)).toEqual([railway]);
    expect([...tree.heldExternals].map((e) => e.id)).toEqual([3]);
    expect(tree.owner.get(pg)).toBe(2);
});
