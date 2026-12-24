/** tests/Feature/InstallOwnerCommandTest.php */
import { Readable } from 'node:stream';
import { afterEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { app } from '@/server/laravel/container';
import { Hash } from '@/server/laravel/hash';
import { Password } from '@/server/laravel/validation';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { PasswordInput } from '@/server/support/Console/PasswordInput';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { Installer } from '@/server/support/Install/Installer';
import { SetupCode } from '@/server/support/Install/SetupCode';
import { UserFactory } from '@tests/factories';
import { assertAuthenticatedAs, config, post, route } from '@tests/harness';
import { pestTest } from '@tests/harness/pest';

afterEach(() => {
    Password.resetDefaults();
});

function selfHostedForOwnerCommand(): void {
    config({ 'serveros.edition': 'self-hosted' });
    app.forgetInstance('entitlements');
    app.instance('entitlements', new SelfHostedEntitlements());
}

function pipeInPassword(password: string): void {
    app.instance(PasswordInput.phpClass, new PasswordInput(Readable.from([Buffer.from(password)])));
}

test('it makes the owner and their first workspace, and the web installer is finished', async () => {
    selfHostedForOwnerCommand();
    await new SetupCode().current();
    pipeInPassword('Correct-Horse-9-Battery');

    await artisan('install:owner', { '--email': ' Sam@Example.com ', '--name': 'Sam Rivers' })
        .expectsOutputToContain('sam@example.com owns this install.')
        .assertExitCode(0);

    const user = await User.query().sole();
    expect(user.dashboard_design).toBe('new');
    const workspace = await Workspace.query().sole();
    expect(user.email).toBe('sam@example.com');
    expect(user.name).toBe('Sam Rivers');
    expect(await Hash.check('Correct-Horse-9-Battery', user.password)).toBe(true);
    expect(user.email_verified_at).not.toBeNull();
    expect(user.password_set_at).not.toBeNull();
    expect(workspace.owner_id).toBe(user.id);
    expect(workspace.slug).toBe('sam-rivers');
    expect(await workspace.roleOf(user)).toBe('owner');
    expect(await Installer.make().isSetUp()).toBe(true);
    expect(new SetupCode().pending()).toBe(false);
});

test('the owner can sign in with that password straight away', async () => {
    selfHostedForOwnerCommand();
    pipeInPassword('Correct-Horse-9-Battery');
    await artisan('install:owner', { '--email': 'sam@example.com', '--name': 'Sam Rivers' }).assertExitCode(0);

    (await post('/login', { email: 'sam@example.com', password: 'Correct-Horse-9-Battery' })).assertRedirect(route('dashboard'));

    await assertAuthenticatedAs(await User.query().sole());
});

test('--workspace names the first workspace', async () => {
    selfHostedForOwnerCommand();
    pipeInPassword('Correct-Horse-9-Battery');

    await artisan('install:owner', { '--email': 'sam@example.com', '--name': 'Sam Rivers', '--workspace': 'Acme Hosting' }).assertExitCode(0);

    const workspace = await Workspace.query().sole();
    expect(workspace.name).toBe('Acme Hosting');
    expect(workspace.slug).toBe('acme-hosting');
});

test('the line ending echo adds is not part of the password', async () => {
    selfHostedForOwnerCommand();
    pipeInPassword('Correct-Horse-9-Battery\n');

    await artisan('install:owner', { '--email': 'sam@example.com', '--name': 'Sam Rivers' }).assertExitCode(0);

    expect(await Hash.check('Correct-Horse-9-Battery', (await User.query().sole()).password)).toBe(true);
});

pestTest(
    'a password the panel would refuse exits 2 and makes nobody',
    {
        'nothing piped in': [''],
        'too short': ['Short-1a'],
        'no symbol or number': ['onlylowercaseletters'],
        'longer than 128': ['Aa1-'.repeat(40)],
    },
    async (password: string) => {
        selfHostedForOwnerCommand();
        Password.defaults(() => Password.min(12).mixedCase().numbers().symbols());
        pipeInPassword(password);

        await artisan('install:owner', { '--email': 'sam@example.com', '--name': 'Sam Rivers' }).assertExitCode(2);

        expect(await User.query().count()).toBe(0);
        expect(await Workspace.query().count()).toBe(0);
        expect(await Installer.make().isSetUp()).toBe(false);
    },
);

test('an install with an owner exits 3 and changes nothing', async () => {
    selfHostedForOwnerCommand();
    const owner = await UserFactory.new().create({ email: 'first@example.com' });
    const before = owner.password;
    pipeInPassword('Correct-Horse-9-Battery');

    await artisan('install:owner', { '--email': 'sam@example.com', '--name': 'Sam Rivers' }).assertExitCode(3);
    await artisan('install:owner', { '--email': 'first@example.com', '--name': 'First' }).assertExitCode(3);

    expect(await User.query().count()).toBe(1);
    expect((await owner.fresh())!.password).toBe(before);
});

test('running it a second time exits 3', async () => {
    selfHostedForOwnerCommand();
    pipeInPassword('Correct-Horse-9-Battery');
    await artisan('install:owner', { '--email': 'sam@example.com', '--name': 'Sam Rivers' }).assertExitCode(0);

    pipeInPassword('Another-Horse-9-Battery');
    await artisan('install:owner', { '--email': 'sam@example.com', '--name': 'Sam Rivers' }).assertExitCode(3);

    expect(await Hash.check('Correct-Horse-9-Battery', (await User.query().sole()).password)).toBe(true);
});

pestTest(
    'a missing or bad email or name exits 1, not 2',
    {
        'no email': [{ '--name': 'Sam Rivers' }],
        'no name': [{ '--email': 'sam@example.com' }],
        'not an email': [{ '--email': 'sam', '--name': 'Sam Rivers' }],
        'a web address for a name': [{ '--email': 'sam@example.com', '--name': 'www.example.com' }],
    },
    async (options: Record<string, string>) => {
        selfHostedForOwnerCommand();
        pipeInPassword('Correct-Horse-9-Battery');

        await artisan('install:owner', options).assertExitCode(1);

        expect(await User.query().count()).toBe(0);
    },
);

test('serveros.com is never set up this way', async () => {
    pipeInPassword('Correct-Horse-9-Battery');

    await artisan('install:owner', { '--email': 'sam@example.com', '--name': 'Sam Rivers' }).assertExitCode(1);

    expect(await User.query().count()).toBe(0);
});
