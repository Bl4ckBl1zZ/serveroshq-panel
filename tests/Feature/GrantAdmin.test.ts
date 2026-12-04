/** tests/Feature/GrantAdminTest.php */
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { UserFactory } from '@tests/factories';

test('it finds the account whatever the case of the email, and makes it an admin', async () => {
    const user = await UserFactory.new().withTwoFactor().create({ email: 'Ops@Example.com' });

    await artisan('admin:grant', { email: '  OPS@example.COM ' }).expectsOutput('Ops@Example.com is an admin.').assertExitCode(0);

    expect((await user.fresh())!.is_admin).toBe(true);
});

test('--revoke takes admin away', async () => {
    const user = await UserFactory.new().admin().create({ email: 'ops@example.com' });

    await artisan('admin:grant', { email: 'ops@example.com', '--revoke': true }).expectsOutput('ops@example.com is no longer an admin.').assertExitCode(0);

    expect((await user.fresh())!.is_admin).toBe(false);
});

test('an email with no account is an error, and nobody changes', async () => {
    const user = await UserFactory.new().create({ email: 'ops@example.com' });

    await artisan('admin:grant', { email: 'Nobody@Example.com' }).expectsOutput('No account uses nobody@example.com. They need to sign up first.').assertExitCode(1);

    expect((await user.fresh())!.is_admin).toBe(false);
});

test('it warns that an unverified email can’t open the admin pages yet', async () => {
    const user = await UserFactory.new().unverified().withTwoFactor().create({ email: 'ops@example.com' });

    await artisan('admin:grant', { email: 'ops@example.com' }).expectsOutput("ops@example.com is an admin, but can't open /admin until their email is verified.").assertExitCode(0);

    expect((await user.fresh())!.is_admin).toBe(true);
});

test('it warns that an account without two-factor can’t open the admin pages yet', async () => {
    const user = await UserFactory.new().create({ email: 'ops@example.com' });

    await artisan('admin:grant', { email: 'ops@example.com' }).expectsOutput("ops@example.com is an admin, but can't open /admin until they turn on two-factor.").assertExitCode(0);

    expect((await user.fresh())!.is_admin).toBe(true);
});
