/**
 * The client half of the extensions seam: a package's UI entry registers slot parts, pages and
 * copy (`registerPackage`), and the panel's lookups (`packageModules`, `loadPage`, the OAuth
 * audience copy, ExtensionSlot) find them as the Vue app's import.meta.glob did.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { clearPackages, registerPackage } from '@/ui/packageRegistry';

function Notice({ note }: { note?: string }) {
    return createElement('p', null, `notice ${note ?? ''}`);
}
function Options() {
    return createElement('p', null, 'options');
}
function Other() {
    return createElement('p', null, 'other slot');
}
function Ledger({ total }: { total: number }) {
    return createElement('h1', null, `Ledger ${total}`);
}
function OwnLogin() {
    return createElement('p', null, 'package login');
}

// Registered before any consumer module is imported, as src/ui/packages.ts does.
registerPackage('serveroshq/acme', {
    modules: {
        'resources/js/slots/auth/Login/notices/B-Second.tsx': { default: () => createElement('p', null, 'second') },
        'resources/js/slots/auth/Login/notices/A-Notice.tsx': { default: Notice },
        'resources/js/slots/auth/Login/sign-in-options/Options.tsx': { default: Options },
        'resources/js/slots/workspace/Help/main/Other.tsx': { default: Other },
        'resources/js/oauth/tickets.ts': { default: { name: 'Tickets', where: 'tickets', notice: 'n', read: 'r', write: 'w' } },
        'resources/js/trialCards.ts': { default: { checking: 'c', pending: 'p' } },
    },
    pages: {
        'resources/js/pages/workspace/Ledger.tsx': async () => ({ default: Ledger }),
        'resources/js/pages/auth/Login.tsx': async () => ({ default: OwnLogin }),
    },
});

afterAll(() => clearPackages());

describe('package UI', () => {
    it('finds slot parts by slot, as the glob did, and renders them in file order', async () => {
        const { packageModules } = await import('@/ui/extensions');
        const { default: ExtensionSlot } = await import('@/ui/components/ExtensionSlot');

        const login = packageModules<React.ComponentType<Record<string, unknown>>>('slots/auth/Login');
        expect(Object.keys(login).sort()).toEqual([
            'vendor/serveroshq/acme/resources/js/slots/auth/Login/notices/A-Notice.tsx',
            'vendor/serveroshq/acme/resources/js/slots/auth/Login/notices/B-Second.tsx',
            'vendor/serveroshq/acme/resources/js/slots/auth/Login/sign-in-options/Options.tsx',
        ]);
        expect(login['vendor/serveroshq/acme/resources/js/slots/auth/Login/notices/A-Notice.tsx']).toBe(Notice);
        expect(Object.keys(packageModules('slots'))).toHaveLength(4);
        expect(packageModules('slots/workspace/settings/Members')).toEqual({});

        const html = renderToStaticMarkup(createElement(ExtensionSlot, { name: 'auth/Login/notices', parts: login, note: 'hi' }));
        expect(html).toBe('<p>notice hi</p><p>second</p>');
    });

    it('gives copy modules whole, like an eager glob', async () => {
        const { packageModules } = await import('@/ui/extensions');
        const { oauthAudienceFor } = await import('@/ui/lib/oauthAudiences');
        const { trialCardsCopy } = await import('@/ui/lib/trialCards');

        expect(Object.keys(packageModules('oauth'))).toEqual(['vendor/serveroshq/acme/resources/js/oauth/tickets.ts']);
        expect(oauthAudienceFor({ tickets: true })?.name).toBe('Tickets');
        expect(oauthAudienceFor({ other: true })).toBeNull();
        expect(trialCardsCopy).toEqual({ checking: 'c', pending: 'p' });
    });

    it('still takes the first form of registration, one kind at a time', async () => {
        const { packageModules, registerPackageModules } = await import('@/ui/extensions');
        registerPackageModules('slots/workspace/settings/Members', { 'vendor/serveroshq/old/resources/js/slots/workspace/settings/Members/after-invitations/Seats.tsx': Other });
        expect(Object.values(packageModules('slots/workspace/settings/Members'))).toEqual([Other]);
    });

    it('resolves a package page by its name, and the panel’s own page wins', async () => {
        const { isPorted, loadPage } = await import('@/ui/pages/resolve');

        expect(isPorted('workspace/Ledger')).toBe(true);
        const Page = (await loadPage('workspace/Ledger')) as React.ComponentType<{ total: number }>;
        expect(renderToStaticMarkup(createElement(Page, { total: 3 }))).toBe('<h1>Ledger 3</h1>');

        const login = await loadPage('auth/Login');
        expect(login).not.toBe(OwnLogin);
    });
});
