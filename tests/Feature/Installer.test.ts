/** tests/Feature/InstallerTest.php */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, test } from 'vitest';
import { CreateNewUser } from '@/server/actions/Fortify/CreateNewUser';
import { Auth } from '@/server/auth';
import { artisan } from '@/server/console/kernel';
import { runScoped, setScoped } from '@/server/context';
import { Request } from '@/server/http/Request';
import { baseDb, db, setDb } from '@/server/db';
import { config as readConfig } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Hash } from '@/server/laravel/hash';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { AddressCheck } from '@/server/support/Install/AddressCheck';
import { EnvFile, environmentValue, setEnvironmentFile } from '@/server/support/Install/EnvFile';
import { Installer } from '@/server/support/Install/Installer';
import { SetupCode } from '@/server/support/Install/SetupCode';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { UserFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, type AssertableInertia, config, followingRedirects, get, getJson, post, postJson, route, testSession, travel } from '@tests/harness';

const INSTALLER_TEST_KEYS = [
    'APP_KEY', 'APP_URL', 'APP_DOMAIN', 'SESSION_DOMAIN', 'SESSION_SECURE_COOKIE', 'DB_CONNECTION', 'DB_HOST', 'DB_PORT', 'DB_DATABASE', 'DB_USERNAME',
    'DB_PASSWORD', 'DB_URL', 'MAIL_MAILER', 'MAIL_SCHEME', 'MAIL_HOST', 'MAIL_PORT', 'MAIL_USERNAME', 'MAIL_PASSWORD', 'MAIL_FROM_ADDRESS', 'MAIL_FROM_NAME',
];

/** Folders a test made next to its install path, removed after it ($this->beforeApplicationDestroyed). */
const made: string[] = [];

afterEach(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function freshSelfHostedInstall(managed: string[] = []): Promise<string> {
    config({ 'serveros.edition': 'self-hosted' });
    app.forgetInstance('entitlements');
    app.instance('entitlements', new SelfHostedEntitlements());

    const directory = String(readConfig('serveros.install.path')) + '-env';
    fs.mkdirSync(directory, { recursive: true });
    made.push(directory);
    const lines = ['# Not the installer’s', 'UNRELATED="keep me as I am"', 'export OTHER=1', ''];
    for (const key of INSTALLER_TEST_KEYS) {
        const value = environmentValue(key);
        if (value !== null && !managed.includes(key)) lines.push(key + '=' + EnvFile.quote(value));
    }
    fs.writeFileSync(directory + '/.env', lines.join('\n') + '\n');
    setEnvironmentFile(directory + '/.env');

    app.instance(AddressCheck.phpClass, new AddressCheck((host) => (host.startsWith('serveros-check-') ? [] : ['203.0.113.10'])));

    return directory + '/.env';
}

async function enterSetupCode(): Promise<void> {
    const code = await new SetupCode().current();
    (await post('/install/code', { code: code.replace(/-/g, ' ').toLowerCase() })).assertRedirect('/install');
}

const identitySetUpAt = async (): Promise<unknown> =>
    ((await db().selectFrom('install_identity').select('set_up_at').executeTakeFirst()) as { set_up_at?: unknown } | undefined)?.set_up_at ?? null;

test('serveros.com never has an installer', async () => {
    (await get('/install')).assertNotFound();
    (await post('/install/code', { code: 'ABCD-EFGH-JKMN' })).assertNotFound();
    const home = await followingRedirects().get('/');
    home.assertOk();
    expect(new URL(home.request.url).pathname.replace(/^\//, '')).not.toMatch(/^install/);
    await artisan('install:code').assertFailed();

    expect(new SetupCode().pending()).toBe(false);
});

test('until it’s set up, every page goes to the installer', async () => {
    await freshSelfHostedInstall();

    (await get('/')).assertRedirect('/install');
    (await get('/login')).assertRedirect('/install');
    // The panel's own CA can be downloaded and trusted before the setup code is typed.
    (await get('/panel-ca.crt')).assertNotFound();
    (await get('/dashboard')).assertRedirect('/install');
    (await post('/register', { name: 'Mallory', email: 'mallory@example.com', password: 'password', password_confirmation: 'password' })).assertStatus(503);
    (await getJson('/api/v1/machines')).assertStatus(503);
    // Laravel's routes keep the domains they booted with (Cloud's), so the workspace home doesn't
    // catch /up on serveros.test there; the port's router follows the edition, so /up is asked on
    // a host the dashboard's routes don't answer.
    (await get('https://elsewhere.test/up')).assertOk();

    (await get('/install')).assertOk().assertInertia((page: AssertableInertia) => page.component('install/Install').where('step', 'code').where('codeCommand', 'npm run artisan -- install:code'));

    expect(await User.query().count()).toBe(0);
    expect(new SetupCode().pending()).toBe(true);
});

test('the whole install, on SQLite: code, server, database, address, email skipped, owner, finish', async () => {
    const envPath = await freshSelfHostedInstall();
    const database = String(readConfig('serveros.install.path')) + '-db/serveros.sqlite';
    fs.mkdirSync(path.dirname(database), { recursive: true });
    made.push(path.dirname(database));
    config({ 'database.connections.none': { driver: 'sqlite', database: '/nonexistent/serveros.sqlite', prefix: '' } });
    config({ 'database.default': 'none' });
    const harness = baseDb();

    try {
        (await get('/install')).assertOk().assertInertia((page: AssertableInertia) => page.where('step', 'code'));
        await enterSetupCode();

        (await get('/install')).assertInertia((page: AssertableInertia) =>
            page
                .where('step', 'check')
                .where('checks', (checks: { key: string; status: string }[]) => checks.map((check) => check.key).includes('extensions') && !checks.some((check) => check.status === 'fail')),
        );
        (await post('/install/check')).assertRedirect('/install');

        (await get('/install')).assertInertia((page: AssertableInertia) => page.where('step', 'database').where('database.status.connected', false).where('database.editable', true));
        (await postJson('/install/database/test', { driver: 'sqlite', database: '/nonexistent/folder/x.sqlite' })).assertJson({ ok: false });
        (await post('/install/database', { driver: 'sqlite', database })).assertRedirect('/install?step=database');
        expect(fs.readFileSync(envPath, 'utf8')).toContain('DB_CONNECTION=sqlite\n');
        expect(fs.readFileSync(envPath, 'utf8')).toContain(`DB_DATABASE=${database}\n`);

        (await get('/install')).assertInertia((page: AssertableInertia) =>
            page
                .where('step', 'database')
                .where('database.status.connected', true)
                .where('database.status.ready', false)
                .where('database.status.pending', (pending: number) => pending > 100),
        );

        const lines = (await post('/install/database/migrate'))
            .assertOk()
            .getContent()
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(lines[0]).toHaveProperty('total');
        expect(lines.at(-1)).toStrictEqual({ finished: true });
        expect(lines.filter((line) => line.done === lines[0]!.total)).toHaveLength(1);

        (await postJson('/install/address/check', { url: 'panel.example.test' }))
            .assertOk()
            .assertJsonPath('lines.0.text', 'panel.example.test points at 203.0.113.10. Make sure that’s this server.')
            .assertJsonCount(1, 'lines');
        (await get('/install')).assertInertia((page: AssertableInertia) => page.where('step', 'address').where('address.editable', true));
        (await post('/install/address', { url: 'https://panel.example.test/some/path' })).assertRedirect('/install');
        const written = fs.readFileSync(envPath, 'utf8');
        expect(written).toContain('APP_URL=https://panel.example.test\n');
        expect(written).toContain('APP_DOMAIN=panel.example.test\n');
        expect(written).toContain('SESSION_DOMAIN=.panel.example.test\n');
        expect(written).toContain('UNRELATED="keep me as I am"\nexport OTHER=1\n');
        config({ 'app.url': 'https://serveros.test', 'app.domain': 'serveros.test' });

        (await get('/install')).assertInertia((page: AssertableInertia) => page.where('step', 'mail'));
        (await post('/install/mail/skip')).assertRedirect('/install');

        (await post('/install/owner', { name: 'Ada Lovelace', email: 'ada@example.com', password: 'password', password_confirmation: 'nope', workspace: 'Acme' })).assertSessionHasErrors(
            'password',
        );
        (await post('/install/owner', { name: 'Ada Lovelace', email: 'ada@example.com', password: 'password', password_confirmation: 'password', workspace: 'Acme' })).assertRedirect(
            '/install',
        );
        expect(await User.query().count()).toBe(0);

        (await get('/install')).assertInertia((page: AssertableInertia) =>
            page.where('step', 'done').where('summary.owner.email', 'ada@example.com').where('summary.workspace.address', 'serveros.test/acme').where('summary.mail', null),
        );

        (await post('/install/finish')).assertRedirect(route('dashboard'));

        const owner = await User.query().sole();
        expect(owner.dashboard_design).toBe('new');
        expect(owner.email).toBe('ada@example.com');
        expect(owner.hasVerifiedEmail()).toBe(true);
        expect(await Hash.check('password', String(owner.password))).toBe(true);
        expect(((await owner.ownedWorkspaces().sole()) as Workspace).slug).toBe('acme');
        expect(await identitySetUpAt()).not.toBeNull();
        expect(new SetupCode().pending()).toBe(false);
        await assertAuthenticatedAs(owner);

        (await get('/install')).assertNotFound();
        (await post('/install/code', { code: 'ABCD-EFGH-JKMN' })).assertNotFound();
        (await post('/install/finish')).assertNotFound();
        await Auth.logout();
        (await get('/')).assertRedirect(route('login'));
        await artisan('install:code').expectsOutputToContain('set up already').assertSuccessful();
    } finally {
        config({ 'database.default': 'sqlite' });
        setDb(harness, 'sqlite');
    }
});

test('wrong setup codes are limited, five every ten minutes from one address', async () => {
    await freshSelfHostedInstall();
    const code = await new SetupCode().current();

    for (let i = 1; i <= 5; i++) {
        (await post('/install/code', { code: 'ABCD-EFGH-JKMN' })).assertSessionHasErrors({ code: 'That’s not the setup code. Check it and try again.' });
    }
    (await post('/install/code', { code })).assertSessionHasErrors({ code: 'Too many wrong codes. Try again in 10 minutes.' });
    (await get('/install')).assertInertia((page: AssertableInertia) => page.where('step', 'code'));

    travel(11).minutes();
    (await post('/install/code', { code })).assertSessionHasNoErrors();
    (await get('/install')).assertInertia((page: AssertableInertia) => page.where('step', 'check'));
});

test('no step can be reached out of order', async () => {
    await freshSelfHostedInstall();
    const owner = { name: 'Mallory', email: 'mallory@example.com', password: 'password', password_confirmation: 'password', workspace: 'Evil' };

    (await post('/install/check')).assertRedirect('/install').assertSessionHasErrors({ code: 'Enter the setup code first.' });
    (await post('/install/owner', owner)).assertSessionHasErrors('code');
    (await post('/install/finish')).assertSessionHasErrors('code');
    (await postJson('/install/database/test', { driver: 'sqlite', database: '/tmp/x.sqlite' })).assertForbidden();
    (await get('/install?step=owner')).assertInertia((page: AssertableInertia) => page.where('step', 'code'));

    await enterSetupCode();
    (await get('/install?step=owner')).assertInertia((page: AssertableInertia) => page.where('step', 'check'));
    (await post('/install/address', { url: 'https://evil.test' })).assertSessionHasErrors({ step: 'Finish the steps before this one first.' });
    (await post('/install/owner', owner)).assertSessionHasErrors('step');
    (await post('/install/mail/skip')).assertSessionHasErrors('step');
    (await post('/install/finish')).assertSessionHasErrors('step');
    (await postJson('/install/database/test', { driver: 'sqlite', database: '/tmp/x.sqlite' })).assertStatus(409);
    (await post('/install/database/migrate')).assertStatus(409);

    await new SetupCode().regenerate();
    (await post('/install/check')).assertSessionHasErrors('code');

    expect(await User.query().count()).toBe(0);
    expect(testSession().get('install.owner', null)).toBeNull();
    expect(await identitySetUpAt()).toBeNull();
});

test('in Docker the database is already set up, so that step is skipped, and the address is the install’s', async () => {
    const envPath = await freshSelfHostedInstall(['DB_CONNECTION', 'DB_DATABASE', 'APP_URL', 'APP_DOMAIN']);
    config({ 'serveros.install.docker': true });

    (await get('/install')).assertInertia((page: AssertableInertia) => page.where('codeCommand', 'serveros-panel setup-code'));
    await enterSetupCode();
    (await post('/install/check')).assertRedirect('/install');

    (await get('/install')).assertInertia((page: AssertableInertia) => page.where('step', 'address').where('progress.database', true).where('address.editable', false));
    (await get('/install?step=database')).assertInertia((page: AssertableInertia) => page.where('database.status.ready', true).where('database.editable', false));
    (await post('/install/database', { driver: 'sqlite', database: '/tmp/x.sqlite' })).assertSessionHasErrors('connection');

    (await post('/install/address', { url: 'https://elsewhere.test' })).assertRedirect('/install');
    (await get('/install')).assertInertia((page: AssertableInertia) => page.where('step', 'mail'));

    const written = fs.readFileSync(envPath, 'utf8');
    expect(written).not.toContain('DB_DATABASE=/tmp');
    expect(written).not.toContain('elsewhere.test');
});

test('email is tried, then saved to .env, and its password never comes back to the page', async () => {
    const envPath = await freshSelfHostedInstall();
    await enterSetupCode();
    await post('/install/check');
    await post('/install/address', { url: 'https://panel.example.test' });
    config({ 'app.url': 'https://serveros.test', 'app.domain': 'serveros.test' });

    (await postJson('/install/mail/test', { host: 'smtp.example.test', port: 587, from_address: 'not an address', to: 'ada@example.com' })).assertStatus(422).assertJson({ ok: false });

    (
        await post('/install/mail', {
            host: 'smtp.example.test',
            port: 465,
            username: 'serveros',
            mail_password: ' s3cret "with" $quotes ',
            from_address: 'serveros@example.test',
            from_name: 'Our ServerOS',
        })
    ).assertRedirect('/install');

    const saved = new EnvFile(envPath).values();
    expect(saved).toMatchObject({
        MAIL_MAILER: 'smtp',
        MAIL_SCHEME: 'smtps',
        MAIL_HOST: 'smtp.example.test',
        MAIL_PORT: '465',
        MAIL_PASSWORD: ' s3cret "with" $quotes ',
        MAIL_FROM_NAME: 'Our ServerOS',
        UNRELATED: 'keep me as I am',
    });

    config({ 'mail.mailers.smtp.password': ' s3cret "with" $quotes ' });
    const page = (await get('/install?step=mail')).assertInertia((p: AssertableInertia) => p.where('step', 'mail').where('mail.hasPassword', true).missing('mail.password'));
    expect(page.getContent()).not.toContain('s3cret');
});

test('writing .env changes only the installer’s keys, keeps everything else, and is for its owner only', () => {
    const file = path.join(os.tmpdir(), 'serveros-env-' + randomBytes(4).toString('hex'));
    fs.writeFileSync(
        file,
        [
            '# ServerOS',
            'APP_NAME="My Panel"',
            'APP_KEY=base64:abc=',
            '',
            '# The database',
            'DB_CONNECTION=mysql',
            'export DB_HOST=old.example.test',
            'DB_PASSWORD=old',
            'DB_PASSWORD=older',
            "UNRELATED='single # quoted'",
            'MAIL_MAILER=log',
        ].join('\n') + '\n',
    );
    fs.chmodSync(file, 0o644);

    const env = new EnvFile(file);
    env.set({
        DB_CONNECTION: 'pgsql',
        DB_HOST: 'db.internal',
        DB_PASSWORD: 'p@ss w\'ord "$HOME" \\ #1',
        DB_PORT: '5432',
    });

    const contents = fs.readFileSync(file, 'utf8');
    const lines = contents.split('\n');
    expect(env.values()).toMatchObject({
        APP_NAME: 'My Panel',
        APP_KEY: 'base64:abc=',
        DB_CONNECTION: 'pgsql',
        DB_HOST: 'db.internal',
        DB_PASSWORD: 'p@ss w\'ord "$HOME" \\ #1',
        DB_PORT: '5432',
        UNRELATED: 'single # quoted',
        MAIL_MAILER: 'log',
    });
    expect(lines.slice(0, 5)).toStrictEqual(['# ServerOS', 'APP_NAME="My Panel"', 'APP_KEY=base64:abc=', '', '# The database']);
    expect(lines[5]).toBe('DB_CONNECTION=pgsql');
    expect(lines[6]).toBe('DB_HOST=db.internal');
    expect(lines[7]).toBe('DB_PASSWORD=old');
    expect(lines[9]).toBe("UNRELATED='single # quoted'");
    expect(lines[10]).toBe('MAIL_MAILER=log');
    expect(lines.at(-1)).toBe('');
    expect(lines[lines.length - 2]).toBe('DB_PORT=5432');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(() => env.set({ DB_HOST: 'evil\nAPP_KEY=x' })).toThrow(RuntimeException);
    expect(() => env.set({ 'not a key': 'x' })).toThrow(RuntimeException);

    fs.rmSync(file, { force: true });
});

test('the setup code is random, kept only as a hash and an encrypted copy, and the same until it’s used', async () => {
    await freshSelfHostedInstall();
    const code = await new SetupCode().current();

    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(await new SetupCode().current()).toBe(code);
    expect(await new SetupCode().matches(code.toLowerCase())).toBe(true);
    expect(await new SetupCode().matches('ABCD-EFGH-JKMN')).toBe(false);
    const stored = fs.readFileSync(new SetupCode().path(), 'utf8');
    expect(stored).not.toContain(code.replace(/-/g, ''));
    expect(stored).not.toContain(code);
    expect(fs.statSync(new SetupCode().path()).mode & 0o777).toBe(0o600);

    await artisan('install:code', { '--plain': true }).expectsOutput(code).assertSuccessful();
    await artisan('install:code').expectsOutputToContain(code).assertSuccessful();
    await artisan('install:code', { '--new': true, '--plain': true }).doesntExpectOutput(code).assertSuccessful();
    expect(await new SetupCode().matches(code)).toBe(false);
});

test('an install that already has accounts is set up, so it has no installer', async () => {
    await freshSelfHostedInstall();
    await new SetupCode().current();
    const user = await UserFactory.new().create();

    (await get('/install')).assertNotFound();
    (await post('/install/code', { code: 'ABCD-EFGH-JKMN' })).assertNotFound();
    (await get('/')).assertRedirect(route('login'));
    (await actingAs(user).get('/')).assertRedirect(route('dashboard'));

    expect(await identitySetUpAt()).not.toBeNull();
    expect(new SetupCode().pending()).toBe(false);
    expect(await Installer.make().isSetUp()).toBe(true);
});

test('while a setup code is waiting, the first sign-up isn’t made the owner', async () => {
    await freshSelfHostedInstall();
    await new SetupCode().current();

    // app(CreateNewUser::class)->create(...) runs with the app's request() in place.
    const req = new Request('https://serveros.test/register');
    req.setSession(testSession());
    const user = await runScoped(async () => {
        setScoped('request', req);
        return new CreateNewUser().create({ name: 'Mallory', email: 'mallory@example.com', password: 'password', password_confirmation: 'password' });
    });

    expect(user.hasVerifiedEmail()).toBe(false);
});

test('the installer makes an APP_KEY when there’s none, before anything else', async () => {
    const envPath = await freshSelfHostedInstall();
    const previous = readConfig('app.key');
    config({ 'app.key': '' });

    (await get('/install')).assertOk();

    expect(String(readConfig('app.key'))).toMatch(/^base64:/);
    expect(readConfig('app.key')).not.toBe(previous);
    expect(new EnvFile(envPath).get('APP_KEY')).toBe(readConfig('app.key'));
});
