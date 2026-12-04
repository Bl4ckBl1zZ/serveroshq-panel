/** tests/Feature/AppSchedulesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { now, travelTo } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { encrypt } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { fakeGateway, ownerOf } from './AppsDeploy.helpers';

async function scheduledApp(spec: Record<string, unknown> = {}): Promise<[Workspace, Machine, string]> {
    fakeGateway();
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            daemon_version: '0.1.1-pre.51',
            inventory: { services: [{ key: 'docker:abc123', name: 'serveros-shop-aaaaaaaaaaaa', status: 'running', details: { managed: 'true' } }] },
        })
        .save();
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), port: 3000, ...spec } },
    });

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/apps/shop/schedules`];
}

async function unlockSchedules(user: User, workspace: Workspace): Promise<void> {
    await user.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    app.instance(TWO_FACTOR_PROVIDER, { verify: (_secret: string, code: string) => code === '123456' } as unknown as TwoFactorAuthenticationProviderContract);
    (await actingAs(user).postJson(workspace.url() + '/console/unlock', { code: '123456' })).assertOk();
}

test('scheduling a command needs what the console needs: two-factor on and the console unlocked', async () => {
    const [workspace, , url] = await scheduledApp();
    const owner = await ownerOf(workspace);
    const schedule = { schedules: [{ command: 'php artisan schedule:run', cron: '* * * * *' }] };

    (await actingAs(owner).putJson(url, schedule)).assertForbidden().assertJsonPath('code', 'two_factor_required');
    await owner.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    (await actingAs(owner).putJson(url, schedule)).assertStatus(423).assertJsonPath('code', 'console_locked');

    await unlockSchedules(owner, workspace);
    (await actingAs(owner).putJson(url, { schedules: [{ command: 'x', cron: 'every minute' }] })).assertUnprocessable().assertJsonValidationErrors('schedules.0.cron');
    (await actingAs(owner).putJson(url, schedule)).assertOk().assertJsonPath('schedules.0.command', 'php artisan schedule:run').assertJsonPath('schedules.0.lastRun', null);
    expect((await Activity.query().where('action', 'app.schedules').sole()).meta).toMatchObject({ added: 1 });
});

test('a due schedule runs in the app’s live container once a minute, as whoever saved it, and never on top of itself', async () => {
    travelTo(now().startOfMinute().addSeconds(5));
    const [workspace, machine, url] = await scheduledApp();
    const owner = await ownerOf(workspace);
    await unlockSchedules(owner, workspace);
    const later = (now().minute + 30) % 60;
    (
        await actingAs(owner).putJson(url, {
            schedules: [
                { command: 'php artisan schedule:run', cron: '* * * * *' },
                { command: 'php artisan backup', cron: `${later} * * * *`, timeout: 900 },
                { command: 'off', cron: '* * * * *', enabled: false },
            ],
        })
    ).assertOk();

    await artisan('apps:run-schedules').expectsOutput('Started 1 scheduled command(s), skipped 0.').assertSuccessful();
    const run = await DaemonJob.query().where('kind', 'service_exec').sole();
    expect(run.service).toBe('docker:abc123');
    expect(run.user_id).toBe(workspace.owner_id);
    expect(String(run.trigger).startsWith('schedule:')).toBe(true);
    expect((run.command as Record<string, unknown>).job).toEqual({ type: 'service_exec', service: 'docker:abc123', command: 'php artisan schedule:run', timeout_secs: 300 });
    Http.assertSent((r: ClientRequest) => r.url().endsWith('/commands') && (r.get('command') as { job: { type: string } }).job.type === 'service_exec');
    expect(await Activity.query().where('action', 'console.command').count()).toBe(0);

    // Not twice in one minute, and not while the last run is still going.
    await artisan('apps:run-schedules').expectsOutput('Started 0 scheduled command(s), skipped 1.');
    travelTo(now().addMinute());
    await machine.forceFill({ last_seen_at: now() }).save();
    await artisan('apps:run-schedules').expectsOutput('Started 0 scheduled command(s), skipped 1.');
    expect((await Activity.query().where('action', 'app.schedule_skipped').sole()).meta).toMatchObject({ reason: 'the run before it is still going' });

    await run.forceFill({ state: 'succeeded', result: { exit_code: 0 } }).save();
    travelTo(now().addMinute());
    await machine.forceFill({ last_seen_at: now() }).save();
    await artisan('apps:run-schedules').expectsOutput('Started 1 scheduled command(s), skipped 0.');

    (await actingAs(owner).getJson(`${workspace.url()}/machines/${machine.id}/apps/shop/jobs/${run.id}`)).assertOk().assertJsonPath('result.exit_code', 0);
});

test('a Compose app can’t have scheduled commands', async () => {
    const [workspace, , url] = await scheduledApp({ compose_file: 'compose.yaml' });
    const owner = await ownerOf(workspace);
    await unlockSchedules(owner, workspace);

    (await actingAs(owner).putJson(url, { schedules: [{ command: 'x', cron: '@hourly' }] })).assertUnprocessable().assertJsonValidationErrors({ schedules: 'run in apps that run as one container' });
});
