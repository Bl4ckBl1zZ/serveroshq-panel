/** src/ui/components/integrations/railway.ts: how the Railway services tray keys, labels and describes a service. */
import { describe, expect, it } from 'vitest';
import { RailwayImport } from '@/server/support/Integrations/Railway/RailwayImport';
import { railwayKey, railwaySource, railwayStatus } from '@/ui/components/integrations/railway';

describe('the Railway services tray', () => {
    it('keys a service in an environment as the server does', () => {
        expect(railwayKey('env-1', 'svc-1')).toBe(RailwayImport.key('env-1', 'svc-1'));
    });

    it('shows each state as a badge, and a service that never deployed as not deployed', () => {
        const deployment = { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:00:00.000Z', stopped: false, canRedeploy: true, canRollback: true };

        expect(railwayStatus({ status: 'up', deployment })).toEqual({ status: 'live', label: 'Up' });
        expect(railwayStatus({ status: 'down', deployment })).toEqual({ status: 'down', label: 'Down' });
        expect(railwayStatus({ status: 'pending', deployment })).toEqual({ status: 'deploying', label: 'Deploying' });
        expect(railwayStatus({ status: 'paused', deployment })).toEqual({ status: 'stopped', label: 'Paused' });
        expect(railwayStatus({ status: 'unknown', deployment })).toEqual({ status: 'stopped', label: 'Unknown' });
        expect(railwayStatus({ status: 'unknown', deployment: null })).toEqual({ status: 'stopped', label: 'Not deployed yet' });
    });

    it('says what a service runs from: its image, else its repository', () => {
        expect(railwaySource({ source: { image: 'redis:7', repo: null } })).toBe('redis:7');
        expect(railwaySource({ source: { image: null, repo: 'acme/shop' } })).toBe('acme/shop');
        expect(railwaySource({ source: null })).toBeNull();
    });
});
