/** tests/Feature/AlertControlsTest.php */
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { route } from '@/server/http/router';
import { signedRoute } from '@/server/laravel/url';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { WeeklySummaryMail } from '@/server/notifications/WeeklySummaryMail';
import { Unsubscribes } from '@/server/mail/Unsubscribes';
import { ServiceWatcher, type ServiceState } from '@/server/support/Health/ServiceWatcher';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get, post } from '@tests/harness';

async function alertWorkspace(attributes: Record<string, unknown> = {}): Promise<Workspace> {
    const owner = await UserFactory.new().create({ email: 'sam@acme.dev' });

    return WorkspaceFactory.new().create({ owner_id: owner.id, ...attributes });
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function sendAlert(workspace: Workspace, event: string): Promise<void> {
    await MonitorAlerts.make().notify(workspace, event, 'Something happened', ['A line.'], workspace.url(), true, 'Open it');
}

async function pivotOf(workspace: Workspace, column: string): Promise<unknown> {
    const member = await workspace.members().withPivot(column).find(workspace.owner_id);

    return (member as unknown as { pivot: Record<string, unknown> }).pivot[column];
}

test('a kind of alert switched off is sent neither by email nor webhook, the rest still are', async () => {
    Notification.fake();
    Http.fake();
    const workspace = await alertWorkspace({ alert_webhook_url: 'https://hooks.example.com/x', alert_muted: ['services'] });

    await sendAlert(workspace, 'service.down');
    Notification.assertNothingSent();
    Http.assertNothingSent();

    await sendAlert(workspace, 'backup.failed');
    await sendAlert(workspace, 'workflow.alert');
    Notification.assertSentToTimes(await ownerOf(workspace), MonitorAlert, 2);
});

test('the alerts dialog saves which kinds are off, and leaving them out keeps them', async () => {
    const workspace = await alertWorkspace();
    const owner = await ownerOf(workspace);
    const url = workspace.url() + '/monitor-alerts';

    (await actingAs(owner).put(url, { email: true, webhook: '', muted: ['services', 'nope'] })).assertSessionHasErrors('muted.1');

    (await actingAs(owner).put(url, { email: true, webhook: '', muted: ['services', 'backups'] })).assertRedirect();
    expect((await workspace.fresh())!.alert_muted).toEqual(['services', 'backups']);

    (await actingAs(owner).put(url, { email: false, webhook: '' })).assertRedirect();
    expect((await workspace.fresh())!.alert_muted).toEqual(['services', 'backups']);
});

test('a Swarm task that stops because Swarm replaced it is not an outage', async () => {
    Notification.fake();
    const workspace = await alertWorkspace();
    const machine: Machine = await MachineFactory.new().for(workspace).create({ name: 'vps1001' });
    const task = (key: string, name: string, status: string) => ({ key, name, kind: 'app', manager: 'docker', status, ports: [] });

    const state: ServiceState = { running: ['docker:aaa111aaa111', 'docker:ccc333ccc333'] };
    await machine
        .forceFill({
            inventory: {
                services: [
                    task('docker:aaa111aaa111', 'shop-frontend.1.93lvikzipqkdzycvjh2kaqjqq', 'stopped'),
                    task('docker:bbb222bbb222', 'shop-frontend.1.0252o4vsa1wfm0tis9eh5grxm', 'running'),
                    task('docker:ccc333ccc333', 'shop-api.1.1einow5eoyo7su3x5avbj0nl1', 'stopped'),
                ],
            },
        })
        .save();

    await new ServiceWatcher().check(machine, state);

    expect(Object.keys(state.down ?? {})).toEqual(['docker:ccc333ccc333']);
    const owner = await ownerOf(workspace);
    Notification.assertSentToTimes(owner, MonitorAlert, 1);
    Notification.assertSentTo(owner, MonitorAlert, (mail: MonitorAlert) => mail.subject.startsWith('shop-api.1.'));
});

test('one already listed as stopped is cleared without a "running again" email once Swarm replaces it', async () => {
    Notification.fake();
    const workspace = await alertWorkspace();
    const machine: Machine = await MachineFactory.new().for(workspace).create();
    await machine
        .forceFill({
            inventory: {
                services: [
                    { key: 'docker:aaa111aaa111', name: 'web.2.93lvikzipqkdzycvjh2kaqjqq', status: 'stopped' },
                    { key: 'docker:bbb222bbb222', name: 'web.2.0252o4vsa1wfm0tis9eh5grxm', status: 'running' },
                ],
            },
        })
        .save();
    const state: ServiceState = { running: ['docker:bbb222bbb222'], down: { 'docker:aaa111aaa111': now().subHour().getTimestamp() } };

    await new ServiceWatcher().check(machine, state);

    expect(state.down).toEqual({});
    Notification.assertNothingSent();
});

test('alert emails carry a one-click unsubscribe for that workspace, which turns off only that person’s alert emails', async () => {
    const workspace = await alertWorkspace();
    const mail = new MonitorAlert('Down', ['A line.'], 'https://x.test', true, 'Open', workspace.id).toMail(await ownerOf(workspace));
    const url = Unsubscribes.url('sam@acme.dev', 'alerts', workspace.id);

    expect(mail.salutationValue).toContain(url);
    expect(mail.salutationValue).toContain('Stop alert emails from this workspace');

    (await get(url)).assertOk().assertSee('Stop alert emails from ' + workspace.name + '?');
    (await post(url)).assertOk().assertSee('Alert emails are off');

    expect(await pivotOf(workspace, 'alert_emails')).toBe('none');
    expect(await Unsubscribes.has('sam@acme.dev')).toBe(false);
});

test('the weekly summary unsubscribes from the summary alone', async () => {
    const workspace = await alertWorkspace();
    const mail = new WeeklySummaryMail(workspace.name, { headline: 'Quiet week', sections: [] } as never, 'https://x.test', workspace.id).toMail(await ownerOf(workspace));
    const url = Unsubscribes.url('sam@acme.dev', 'summary', workspace.id);
    expect(mail.salutationValue).toContain(url);

    (await post(url)).assertOk().assertSee('Weekly summary is off');

    expect(Boolean(await pivotOf(workspace, 'weekly_summary'))).toBe(false);
});

test('an unsubscribe link for a list must be signed and name a workspace', async () => {
    const workspace = await alertWorkspace();

    (await get(route('unsubscribe', { email: 'sam@acme.dev', list: 'alerts', workspace: workspace.id }))).assertForbidden();
    (await get(signedRoute('unsubscribe', { email: 'sam@acme.dev', list: 'alerts' }))).assertNotFound();
    (await get(signedRoute('unsubscribe', { email: 'sam@acme.dev', list: 'everything', workspace: workspace.id }))).assertNotFound();
});
