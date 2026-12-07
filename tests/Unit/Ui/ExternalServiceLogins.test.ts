/** src/ui/components/externalServices/externalServices.ts: which sign-in a kind asks for, and how its host shows. */
import { describe, expect, it } from 'vitest';
import { ExternalService } from '@/server/models/ExternalService';
import { ADDABLE_KINDS, hostAddress, kindIcon, kindLabel, kindsFor, loginKind } from '@/ui/components/externalServices/externalServices';

describe('external service sign-in in the dialog', () => {
    it('offers the same kinds as the server, and labels every kind with its own label and icon', () => {
        expect([...ADDABLE_KINDS]).toEqual([...ExternalService.ADDABLE_KINDS]);
        expect(new Set(ExternalService.KINDS.map(kindLabel)).size).toBe(ExternalService.KINDS.length);
        expect(new Set(ExternalService.KINDS.map(kindIcon)).size).toBe(ExternalService.KINDS.length);
        expect(kindLabel('app')).toBe('App');
    });

    it('lets a service keep a kind that can no longer be added, as the server does', () => {
        expect(kindsFor(null)).toEqual(['database', 'storage', 'api']);
        expect(kindsFor({ kind: 'storage' })).toEqual(['database', 'storage', 'api']);
        expect(kindsFor({ kind: 'cache' })).toEqual(['database', 'storage', 'api', 'cache']);
        for (const kind of ExternalService.KINDS) expect(kindsFor({ kind }), kind).toEqual(ExternalService.kindsFor({ kind } as ExternalService));
    });

    it('asks for the same sign-in as the server, kind by kind', () => {
        for (const kind of ExternalService.KINDS) expect(loginKind(kind), kind).toBe(ExternalService.loginKind(kind));
        expect(loginKind('app')).toBeNull();
    });

    it('shows a host with its port, and brackets an IPv6 address', () => {
        expect(hostAddress({ host: 'db.example.com', port: 5432 })).toBe('db.example.com:5432');
        expect(hostAddress({ host: '2001:db8::1', port: 5432 })).toBe('[2001:db8::1]:5432');
        expect(hostAddress({ host: '10.0.0.5', port: null })).toBe('10.0.0.5');
        expect(hostAddress({ host: null, port: 5432 })).toBeNull();
    });
});
