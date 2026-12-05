import { expect, test } from 'vitest';
import type { Service } from '@/ui/components/machines/serviceFormat';
import { memberKey, serviceGroupItems } from '@/ui/components/services/groupDialogItems';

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
