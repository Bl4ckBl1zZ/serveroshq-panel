import { describe, expect, it } from 'vitest';
import { store as loginStore } from '@/ui/routes/login';
import { update as profileUpdate } from '@/ui/routes/profile';
import { show as machineShow } from '@/ui/routes/workspace/machines';
import { switchMethod } from '@/ui/routes/workspace';

describe('Wayfinder facade over the route registry', () => {
    it('builds the same URLs and form definitions as the Wayfinder modules', () => {
        expect(loginStore()).toEqual({ url: '/login', method: 'post' });
        expect(loginStore.form()).toEqual({ action: '/login', method: 'post' });
        expect(profileUpdate.form()).toEqual({ action: '/settings/profile?_method=PATCH', method: 'post' });
        expect(machineShow.url({ workspace: 'acme', machine: 3 })).toBe('/acme/machines/3');
        expect(machineShow.url([{ slug: 'acme' }, { id: 4 }])).toBe('/acme/machines/4');
        expect(machineShow.url({ workspace: 'acme', machine: 3 }, { query: { tab: 'services' } })).toBe('/acme/machines/3?tab=services');
        expect(switchMethod.definition.methods).toContain('get');
    });
});
