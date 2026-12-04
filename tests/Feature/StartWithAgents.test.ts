/** tests/Feature/StartWithAgentsTest.php */
import { beforeEach, test } from 'vitest';
import { UserFactory } from '@tests/factories';
import { actingAs, config, get, post, route } from '@tests/harness';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

beforeEach(() => {
    config({ 'serveros.agents': true });
});

test('starting with Agents signs up and lands on Agents, not connect a machine', async () => {
    (await get('/start/agents')).assertRedirect(route('register'));

    (
        await post(route('register.store'), {
            name: 'Alex Rivera',
            email: 'alex@northwind.dev',
            password: 'password',
            password_confirmation: 'password',
        })
    ).assertRedirect(route('dashboard', { to: '/agents' }));

    const user = (await User.query().where('email', 'alex@northwind.dev').first()) as User;
    await user.markEmailAsVerified();
    const workspace = (await user.defaultWorkspace()) as Workspace;
    (await actingAs((await user.fresh())!).get(route('dashboard', { to: '/agents' }))).assertRedirect(workspace.url().replace(/\/+$/, '') + '/agents');
});

test('signed in, starting with Agents goes straight there', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).get('/start/agents')).assertRedirect(route('dashboard', { to: '/agents' }));
});

test('there is no Agents to start with while it is off', async () => {
    config({ 'serveros.agents': false });

    (await get('/start/agents')).assertNotFound();
});
