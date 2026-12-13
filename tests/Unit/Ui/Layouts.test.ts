import { expect, test, vi } from 'vitest';
import { defaultLayout } from '@/ui/layouts/pickLayout';
import { packagePages } from '@/ui/packageRegistry';
import { loadPage } from '@/ui/pages/resolve';

test('workspace visits keep the same frame and shell, including package settings', () => {
    const machines = defaultLayout('workspace/Machines', {})!;
    const settings = defaultLayout('workspace/settings/Members', {})!;
    const ledger = 'workspace/Ledger';
    expect(machines).toHaveLength(2);
    expect(defaultLayout('workspace/Logs', {})).toEqual(machines);
    expect(settings).toHaveLength(3);
    expect(settings.slice(0, 2)).toEqual(machines);
    expect(defaultLayout(ledger, { props: { extensions: { settings: [{ component: ledger }] } } })).toEqual(settings);
    expect(defaultLayout(ledger, {})).toEqual(machines);
    expect(defaultLayout('errors/Error', {})).toBeNull();
    expect(defaultLayout('auth/Login', {})![1]).not.toBe(machines[1]);
});

test('a failed layout import can be retried on the next visit to the same page', async () => {
    vi.doMock('@/ui/layouts/AuthLayout', () => { throw new Error('test chunk unavailable'); });
    const first = loadPage('auth/Login');
    try {
        expect(loadPage('auth/Login')).toBe(first);
        await expect(first).rejects.toThrow();
    } finally {
        vi.doUnmock('@/ui/layouts/AuthLayout');
    }
    const next = loadPage('auth/Login');
    expect(next).not.toBe(first);
    await expect(next).resolves.toBeTruthy();
    expect(loadPage('auth/Login')).toBe(next);
});

test('standalone pages do not depend on the workspace or admin shell', async () => {
    vi.doMock('@/ui/layouts/WorkspaceLayout', () => { throw new Error('test workspace shell unavailable'); });
    vi.doMock('@/ui/layouts/AdminLayout', () => { throw new Error('test admin shell unavailable'); });
    try {
        for (const name of ['workspace/SlackLink', 'workspace/SshAccessApproval', 'admin/Pulse']) {
            await expect(loadPage(name)).resolves.toHaveProperty('layout');
        }
    } finally {
        vi.doUnmock('@/ui/layouts/WorkspaceLayout');
        vi.doUnmock('@/ui/layouts/AdminLayout');
    }
});

test('a package page only waits for its settings layout when the workspace requires it', async () => {
    const name = 'workspace/Ledger';
    const Ledger = () => null;
    const settings = { props: { extensions: { settings: [{ component: name }] } } };
    packagePages.set(name, async () => ({ default: Ledger }));
    vi.doMock('@/ui/layouts/workspace/WorkspaceSettingsLayout', () => { throw new Error('test settings chunk unavailable'); });
    try {
        try {
            await expect(loadPage(name)).resolves.toBe(Ledger);
            await expect(loadPage(name, settings)).rejects.toThrow();
        } finally {
            vi.doUnmock('@/ui/layouts/workspace/WorkspaceSettingsLayout');
        }
        await expect(loadPage(name, settings)).resolves.toBe(Ledger);
    } finally {
        packagePages.delete(name);
    }
});
