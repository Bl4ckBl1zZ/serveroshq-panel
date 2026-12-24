/** tests/Feature/Settings/BlurIpsTest.php */
import { expect, test } from 'vitest';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, put } from '@tests/harness';

const URL = '/settings/profile/blur-ips';

test('IP addresses show by default, and blurring them can be turned on and off', async () => {
    const user = await UserFactory.new().create();
    expect((await user.refresh()).blur_ips).toBe(false);

    (await actingAs(user).from('/settings/profile').put(URL, { blur: true })).assertRedirect('/settings/profile');

    expect((await user.refresh()).blur_ips).toBe(true);

    (await actingAs(user).put(URL, { blur: false })).assertRedirect();

    expect((await user.refresh()).blur_ips).toBe(false);
});

test('every page knows whether to blur, so it applies in every workspace', async () => {
    const user = await UserFactory.new().create();
    await user.forceFill({ blur_ips: true }).save();
    const workspace = await WorkspaceFactory.new().create();
    await workspace.members().attach(user, { role: 'member' });

    (await actingAs(user).get(`${workspace.url()}/settings/profile`))
        .assertOk()
        .assertInertia((page) => page.component('workspace/settings/Profile').where('auth.user.blur_ips', true));
});

test('only on or off is accepted', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).put(URL, { blur: 'sometimes' })).assertSessionHasErrors('blur');

    expect((await user.refresh()).blur_ips).toBe(false);
});

test('guests cannot change it', async () => {
    (await put(URL, { blur: true })).assertRedirect();
});
