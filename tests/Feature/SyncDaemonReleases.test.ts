/** tests/Feature/SyncDaemonReleasesTest.php */
import crypto from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { getJson } from '@tests/harness';
import { app } from '@/server/laravel/container';
import { artisan } from '@/server/console/kernel';
import { buildSchedule } from '@/server/console/schedule';
import { ConnectionException, Http } from '@/server/httpClient';
import { DaemonRelease } from '@/server/models/DaemonRelease';

const RELEASE_FEED = 'https://serveros.com/api/daemon/releases/latest';

function feedRelease(version: string, channel = 'stable'): Record<string, unknown> {
    return {
        version,
        url: `https://releases.serveros.com/${version}/serverosd-${version}-linux-amd64`,
        sha256: crypto.createHash('sha256').update(version).digest('hex'),
        signature: Buffer.from('s'.repeat(64)).toString('base64'),
        channel,
        min_from: null,
        notes_url: null,
    };
}

test('a self-hosted panel copies serveros.com’s daemon releases, so its machines update', async () => {
    Http.fake((request) => {
        const query = new URL(request.url()).searchParams;
        const key = `${query.get('channel')} ${query.get('arch')}`;
        if (key === 'stable amd64') return Http.response(feedRelease('v0.1.1-pre.36'));
        if (key === 'canary amd64') return Http.response(feedRelease('v0.1.2-canary.1', 'canary'));
        return Http.response({ message: 'Not found' }, 404);
    });
    const push = vi.fn(async (_arch: string) => ({ offered: [], failed: [], waiting: [] }));
    app.instance('App\\Support\\DaemonUpdates', { push });

    await artisan('daemon:sync-releases').assertSuccessful();

    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith('amd64');
    expect(await DaemonRelease.query().count()).toBe(2);
    expect((await DaemonRelease.latest('stable', 'amd64'))?.toCandidate()).toMatchObject({
        version: 'v0.1.1-pre.36',
        url: 'https://releases.serveros.com/v0.1.1-pre.36/serverosd-v0.1.1-pre.36-linux-amd64',
        sha256: crypto.createHash('sha256').update('v0.1.1-pre.36').digest('hex'),
        channel: 'stable',
    });
    expect((await DaemonRelease.latest('canary', 'amd64'))?.version).toBe('v0.1.2-canary.1');
    expect(await DaemonRelease.latest('stable', 'arm64')).toBeNull();

    (await getJson('/api/daemon/releases/latest?channel=stable&arch=x86_64')).assertOk().assertJsonPath('version', 'v0.1.1-pre.36');

    await artisan('daemon:sync-releases').assertSuccessful();
    expect(await DaemonRelease.query().count()).toBe(2);
    expect(push).toHaveBeenCalledTimes(1);
});

test('an answer that isn’t a release is skipped, and an unreachable feed fails', async () => {
    Http.fake({ [RELEASE_FEED + '*']: Http.response({ version: 'latest', sha256: 'nope' }) });
    const push = vi.fn();
    app.instance('App\\Support\\DaemonUpdates', { push });

    await artisan('daemon:sync-releases').assertSuccessful();
    expect(await DaemonRelease.query().count()).toBe(0);

    Http.fake(() => {
        throw new ConnectionException('down');
    });
    await artisan('daemon:sync-releases').assertFailed();
    expect(push).not.toHaveBeenCalled();
});

test('the release feed is only copied on self-hosted installs', async () => {
    const scheduled = async () => (await buildSchedule()).events().some((event) => String(event.command ?? '').includes('daemon:sync-releases'));

    expect(await scheduled()).toBe(false);
});
