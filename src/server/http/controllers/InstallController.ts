/**
 * App\Http\Controllers\InstallController (app/Http/Controllers/InstallController.php): the web
 * installer of a self-hosted install, one step at a time.
 *
 *   show          GET   install                   install.show              (install/Install)
 *   code          POST  install/code              install.code
 *   check         POST  install/check             install.check
 *   testDatabase  POST  install/database/test     install.database.test
 *   saveDatabase  POST  install/database          install.database
 *   migrate       POST  install/database/migrate  install.database.migrate  (NDJSON stream)
 *   checkAddress  POST  install/address/check     install.address.check
 *   saveAddress   POST  install/address           install.address
 *   testMail      POST  install/mail/test         install.mail.test
 *   saveMail      POST  install/mail              install.mail
 *   skipMail      POST  install/mail/skip         install.mail.skip
 *   saveOwner     POST  install/owner             install.owner
 *   finish        POST  install/finish            install.finish
 */
import { sql } from 'kysely';
import { createWorkspace } from '@/server/actions/Workspaces/CreateWorkspace';
import { Auth } from '@/server/auth';
import { passwordRules } from '@/server/concerns/PasswordValidationRules';
import { profileRules } from '@/server/concerns/ProfileValidationRules';
import { transaction } from '@/server/db';
import { Artisan } from '@/server/console/kernel';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config, setConfig } from '@/server/laravel/config';
import { Hash } from '@/server/laravel/hash';
import { filterIp } from '@/server/laravel/ip';
import { basePath } from '@/server/laravel/paths';
import { RateLimiterService } from '@/server/laravel/rateLimiter';
import { transChoice } from '@/server/laravel/translator';
import { Rule } from '@/server/laravel/validation';
import { Password } from '@/server/laravel/validation/Password';
import { Validator } from '@/server/laravel/validation/Validator';
import { User } from '@/server/models/User';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DocsUrl } from '@/server/support/Docs/DocsUrl';
import { AddressCheck } from '@/server/support/Install/AddressCheck';
import { DatabaseSetup, type DatabaseSettings, type DatabaseStatus } from '@/server/support/Install/DatabaseSetup';
import { EnvFile } from '@/server/support/Install/EnvFile';
import { Installer, type InstallStep } from '@/server/support/Install/Installer';
import { MailSetup, type MailSettings } from '@/server/support/Install/MailSetup';
import { ServerChecks } from '@/server/support/Install/ServerChecks';
import { SetupCode } from '@/server/support/Install/SetupCode';
import { workspaceSlugs } from '@/server/support/WorkspaceSlugs';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { Cookie } from '../cookies';
import { Inertia, inertia } from '../inertia';
import { entered, SESSION_KEY } from '../middleware/app/EnsureInstalling';
import { redirect } from '../redirect';
import type { Request } from '../Request';
import { json, StreamedResponse, type HttpResponse } from '../responses';
import { route } from '../router';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;
type Progress = Record<InstallStep, boolean>;

const CODE_TRIES = 5;

// The installer runs before there is an account to record anything against.
export const audit: ControllerAudit = {
    code: NotAudited('The installer, before the install has an account'),
    check: NotAudited('The installer, before the install has an account'),
    testDatabase: NotAudited('The installer, before the install has an account'),
    saveDatabase: NotAudited('The installer, before the install has an account'),
    migrate: NotAudited('The installer, before the install has an account'),
    checkAddress: NotAudited('The installer, before the install has an account'),
    saveAddress: NotAudited('The installer, before the install has an account'),
    testMail: NotAudited('The installer, before the install has an account'),
    saveMail: NotAudited('The installer, before the install has an account'),
    skipMail: NotAudited('The installer, before the install has an account'),
    saveOwner: NotAudited('The installer, before the install has an account'),
    finish: NotAudited('The installer, before the install has an account'),
};

const env = () => new EnvFile();
const setupCode = () => new SetupCode();
const database = () => new DatabaseSetup();

const filled = (value: unknown): boolean => value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '') && !(Array.isArray(value) && value.length === 0);

/** The request's database status, worked out once ($request->attributes 'install.database'). */
const statuses = new WeakMap<Request, Promise<DatabaseStatus>>();

function databaseStatus(req: Request): Promise<DatabaseStatus> {
    let status = statuses.get(req);
    if (status === undefined) {
        status = database().status();
        statuses.set(req, status);
    }

    return status;
}

async function progress(req: Request): Promise<Progress> {
    const session = req.session();
    const out = { code: entered(req, setupCode()) } as Progress;
    out.check = out.code && Boolean(session.get('install.done.check'));
    out.database = out.check && (await databaseStatus(req)).ready;
    out.address = out.database && Boolean(session.get('install.done.address'));
    out.mail = out.address && Boolean(session.get('install.done.mail'));
    const owner = session.get('install.owner');
    out.owner = out.mail && owner !== null && typeof owner === 'object';
    out.done = false;

    return out;
}

function current(p: Progress): InstallStep {
    return Installer.STEPS.find((step) => p[step] === false) ?? 'done';
}

async function before(req: Request, step: InstallStep): Promise<HttpResponse | null> {
    const p = await progress(req);
    const index = Installer.STEPS.indexOf(step);
    for (const earlier of Installer.STEPS.slice(0, index)) {
        if (!p[earlier]) {
            return req.expectsJson() || req.routeIs('install.database.migrate')
                ? json({ message: 'Finish the steps before this one first.' }, 409)
                : redirect('/install').withErrors({ step: 'Finish the steps before this one first.' });
        }
    }

    return null;
}

function save(values: Record<string, string>): void {
    env().set(values);
}

function databaseEditable(): boolean {
    const file = env();

    return file.writable() && !DatabaseSetup.KEYS.some((key) => file.managedElsewhere(key));
}

function addressEditable(): boolean {
    const file = env();

    return file.writable() && !file.managedElsewhere('APP_URL');
}

function mailEditable(): boolean {
    const file = env();

    return file.writable() && !MailSetup.KEYS.some((key) => file.managedElsewhere(key));
}

const NO_BREAKS = 'not_regex:/[\\r\\n\\0]/';

function databaseValidator(req: Request): Validator {
    // exclude_if:driver,sqlite
    const sqlite = String(req.input('driver') ?? '') === 'sqlite';

    return Validator.make(
        req.all(),
        {
            driver: ['required', Rule.in(['pgsql', 'mysql', 'sqlite'])],
            ...(sqlite ? {} : { host: ['required', 'string', 'max:255', 'regex:/^[A-Za-z0-9.\\-:_\\[\\]]+$/'] }),
            ...(sqlite ? {} : { port: ['nullable', 'integer', 'between:1,65535'] }),
            database: ['required', 'string', 'max:255', NO_BREAKS],
            ...(sqlite ? {} : { username: ['nullable', 'string', 'max:255', NO_BREAKS] }),
            ...(sqlite ? {} : { db_password: ['nullable', 'string', 'max:1024', NO_BREAKS] }),
        } as never,
        { 'host.regex': 'That isn’t a host name or address.' },
        { db_password: 'password' },
    );
}

function databaseSettings(input: Bag): DatabaseSettings {
    const driver = String(input.driver);
    if (driver === 'sqlite') return { driver: 'sqlite', database: String(input.database) };

    const settings: DatabaseSettings = {
        driver,
        host: String(input.host),
        port: input.port !== undefined && input.port !== null ? Math.trunc(Number(input.port)) : driver === 'pgsql' ? 5432 : 3306,
        database: String(input.database),
        username: input.username !== undefined && input.username !== null ? String(input.username) : '',
        password: '',
    };

    // The saved password is only sent back to the server it was saved for.
    let password: unknown = input.db_password ?? null;
    if (!filled(password) && savedDatabaseServer(settings)) password = env().get('DB_PASSWORD');
    settings.password = typeof password === 'string' ? password : '';

    return settings;
}

function savedDatabaseServer(settings: DatabaseSettings): boolean {
    const name = String(config('database.default') ?? '');
    const saved = (config<Bag | null>(`database.connections.${name}`, null) ?? {}) as Bag;
    const driver = saved.driver === 'mariadb' ? 'mysql' : String(saved.driver ?? '');
    const port = saved.port !== undefined && saved.port !== null && saved.port !== '' ? Number(saved.port) : driver === 'pgsql' ? 5432 : 3306;

    return (
        driver === settings.driver &&
        String(saved.host ?? '').toLowerCase() === String(settings.host ?? '').toLowerCase() &&
        port === settings.port &&
        String(saved.username ?? '') === String(settings.username ?? '')
    );
}

function mailValidator(req: Request, withRecipient = false): Validator {
    return Validator.make(
        req.all(),
        {
            host: ['required', 'string', 'max:255', 'regex:/^[A-Za-z0-9.\\-:_\\[\\]]+$/'],
            port: ['required', 'integer', 'between:1,65535'],
            username: ['nullable', 'string', 'max:255', NO_BREAKS],
            mail_password: ['nullable', 'string', 'max:1024', NO_BREAKS],
            from_address: ['required', 'email', 'max:255'],
            from_name: ['nullable', 'string', 'max:100', NO_BREAKS],
            ...(withRecipient ? { to: ['required', 'email', 'max:255'] } : {}),
        } as never,
        { 'host.regex': 'That isn’t a host name or address.' },
        { mail_password: 'password', from_address: 'from address', to: 'address to send the test to' },
    );
}

function mailSettings(input: Bag): MailSettings {
    const settings: MailSettings = {
        host: String(input.host),
        port: Math.trunc(Number(input.port)),
        username: input.username !== undefined && input.username !== null ? String(input.username) : null,
        password: null,
        from_address: String(input.from_address),
        from_name: input.from_name !== undefined && input.from_name !== null ? String(input.from_name) : null,
    };

    // The saved password is only sent back to the server it was saved for.
    let password: unknown = input.mail_password ?? null;
    if (!filled(password) && savedMailServer(settings)) {
        const saved = config('mail.mailers.smtp.password');
        password = typeof saved === 'string' && saved !== '' ? saved : null;
    }
    settings.password = typeof password === 'string' ? password : null;

    return settings;
}

function savedMailServer(settings: MailSettings): boolean {
    const smtp = (config<Bag | null>('mail.mailers.smtp', null) ?? {}) as Bag;

    return (
        String(smtp.host ?? '').toLowerCase() === settings.host.toLowerCase() &&
        Number(smtp.port) === settings.port &&
        String(smtp.username ?? '') === String(settings.username ?? '')
    );
}

/** parse_url's host, scheme, port and credentials, for the URLs normalizeUrl accepts. */
function parseUrl(url: string): { scheme: string; host: string; port: string; user: boolean } | null {
    const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(?:([^@/?#]*)@)?(\[[^\]]*\]|[^:/?#]*)(?::(\d*))?/.exec(url);
    if (match === null) return null;

    return { scheme: match[1]!, host: match[3]!, port: match[4] ?? '', user: match[2] !== undefined };
}

function normalizeUrl(given: unknown): string | null {
    if (typeof given !== 'string') return null;
    let url = given.trim();
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;

    const parts = parseUrl(url);
    const host = (parts?.host ?? '').toLowerCase();
    const scheme = (parts?.scheme ?? '').toLowerCase();
    const valid = filterIp(host) || /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host);
    if (parts === null || !['http', 'https'].includes(scheme) || !valid || parts.user) return null;

    return scheme + '://' + host + (parts.port !== '' ? ':' + parts.port : '');
}

function hostOf(url: string): string {
    return parseUrl(url)?.host ?? '';
}

async function databaseProps(req: Request): Promise<Bag> {
    const name = String(config('database.default') ?? '');
    const connection = (config<Bag | null>(`database.connections.${name}`, null) ?? {}) as Bag;
    const driver = String(connection.driver ?? 'pgsql');

    return {
        status: await databaseStatus(req),
        editable: databaseEditable(),
        settings: {
            driver: driver === 'mariadb' ? 'mysql' : driver,
            label: DatabaseSetup.LABELS[driver] ?? driver,
            host: driver === 'sqlite' ? null : (connection.host ?? null),
            port: driver === 'sqlite' ? null : (connection.port ?? null),
            database: connection.database ?? null,
            username: driver === 'sqlite' ? null : (connection.username ?? null),
        },
        hasPassword: filled(connection.password ?? null),
        drivers: await DatabaseSetup.availableDrivers(),
        sqlitePath: basePath('database/database.sqlite'),
    };
}

function addressProps(req: Request): Bag {
    const url = String(config('app.url') ?? '').replace(/\/+$/, '');

    return {
        url,
        suggested: ['', 'http://localhost', 'http://localhost:8000'].includes(url) ? req.root() : url,
        editable: addressEditable(),
        tunnel: config('serveros.tunnel') === 'cloudflare',
    };
}

function mailProps(): Bag {
    const smtp = (config<Bag | null>('mail.mailers.smtp', null) ?? {}) as Bag;
    const saved = config('mail.default') === 'smtp';

    return {
        editable: mailEditable(),
        saved,
        host: saved ? (smtp.host ?? null) : null,
        port: saved ? (smtp.port ?? null) : null,
        username: saved ? (smtp.username ?? null) : null,
        hasPassword: saved && filled(smtp.password ?? null),
        fromAddress: saved ? config('mail.from.address') : null,
        fromName: config('mail.from.name') || 'ServerOS',
    };
}

function ownerProps(req: Request): Bag {
    const saved = req.session().get<Bag | null>('install.owner', null);

    return {
        passwordRules: Password.default().toPasswordRulesString(),
        saved: saved !== null && typeof saved === 'object' ? { name: saved.name, email: saved.email, workspace: saved.workspace } : null,
    };
}

function summary(req: Request): Bag {
    const owner = req.session().get<Bag>('install.owner', {});
    const connection = (config<Bag | null>(`database.connections.${String(config('database.default') ?? '')}`, null) ?? {}) as Bag;
    const driver = String(connection.driver ?? '');

    return {
        address: String(config('app.url') ?? '').replace(/\/+$/, ''),
        database: (DatabaseSetup.LABELS[driver] ?? driver) + (driver === 'sqlite' ? '' : ', ' + String(connection.database ?? '') + ' on ' + String(connection.host ?? '')),
        mail: config('mail.default') === 'smtp' ? 'From ' + String(config('mail.from.address') ?? '') + ', through ' + String(config('mail.mailers.smtp.host') ?? '') : null,
        owner: { name: owner.name, email: owner.email },
        workspace: { name: owner.workspace, address: Dashboard.host() + '/' + String(owner.slug ?? '') },
    };
}

export const show: Handler = async (req) => {
    const p = await progress(req);
    const at = current(p);
    const code = setupCode();

    if (!code.pending()) await code.regenerate();

    const asked = req.query.step;
    const step =
        typeof asked === 'string' && (Installer.STEPS as readonly string[]).includes(asked) && p.code && Installer.STEPS.indexOf(asked as InstallStep) <= Installer.STEPS.indexOf(at)
            ? (asked as InstallStep)
            : at;

    const extra: Bag =
        step === 'check'
            ? { checks: await new ServerChecks().run() }
            : step === 'database'
              ? { database: await databaseProps(req) }
              : step === 'address'
                ? { address: addressProps(req) }
                : step === 'mail'
                  ? { mail: mailProps() }
                  : step === 'owner'
                    ? { owner: ownerProps(req) }
                    : step === 'done'
                      ? { summary: summary(req) }
                      : {};

    return inertia('install/Install', {
        step,
        current: at,
        progress: p,
        docker: Installer.docker(),
        codeCommand: Installer.docker() ? 'serveros-panel setup-code' : 'npm run artisan -- install:code',
        guideUrl: DocsUrl.page('guides', 'self-hosting'),
        ...extra,
    });
};

export const code: Handler = async (req) => {
    const limiter = new RateLimiterService(Cache.store());
    const limit = 'install-code:' + req.ip();
    if (await limiter.tooManyAttempts(limit, CODE_TRIES)) {
        const minutes = Math.max(1, Math.ceil((await limiter.availableIn(limit)) / 60));

        return redirect('/install').withErrors({
            code: transChoice('Too many wrong codes. Try again in :count minute.|Too many wrong codes. Try again in :count minutes.', minutes, { count: minutes }),
        });
    }

    const given = req.input('code');
    const setup = setupCode();
    if (!(await setup.matches(typeof given === 'string' ? given : null))) {
        await limiter.hit(limit, 600);

        return redirect('/install').withErrors({ code: 'That’s not the setup code. Check it and try again.' });
    }

    await limiter.clear(limit);
    await req.session().regenerate();
    req.session().put(SESSION_KEY, setup.fingerprint());

    return redirect('/install');
};

export const check: Handler = async (req) => {
    const refused = await before(req, 'check');
    if (refused !== null) return refused;

    if (!ServerChecks.passed(await new ServerChecks().run())) {
        return redirect('/install?step=check').withErrors({ check: 'Fix what’s marked first, then check again.' });
    }

    req.session().put('install.done.check', true);

    return redirect('/install');
};

export const testDatabase: Handler = async (req) => {
    const refused = await before(req, 'database');
    if (refused !== null) return refused;

    const validator = databaseValidator(req);
    if (await validator.fails()) return json({ ok: false, message: validator.errors().first() }, 422);

    const result = await database().test(databaseSettings(await validator.validated()));

    return json(result.error === null ? { ok: true, message: 'Connected to ' + DatabaseSetup.LABELS[result.driver] + '.' } : { ok: false, message: result.error });
};

export const saveDatabase: Handler = async (req) => {
    const refused = await before(req, 'database');
    if (refused !== null) return refused;
    if (!databaseEditable()) {
        return redirect('/install?step=database').withErrors({
            connection: 'These settings come from outside the panel (' + env().path() + ' can’t change them), so the installer can’t change the database.',
        });
    }

    const validator = databaseValidator(req);
    if (await validator.fails()) return redirect('/install?step=database').withErrors(validator.errors().toArray());

    const settings = databaseSettings(await validator.validated());
    const result = await database().test(settings);
    if (result.error !== null) return redirect('/install?step=database').withErrors({ connection: result.error });
    settings.driver = result.driver;

    const values = DatabaseSetup.envValues(settings);
    if (env().get('DB_URL') !== null) values.DB_URL = '';
    save(values);
    await database().use(settings);

    return redirect('/install?step=database');
};

export const migrate: Handler = async (req) => {
    const refused = await before(req, 'database');
    if (refused !== null) return refused;

    const status = await databaseStatus(req);
    if (!status.connected) return json({ message: status.error }, 422);
    const setup = database();
    const total = (await setup.pending()).length;

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            const send = (line: Bag) => controller.enqueue(encoder.encode(JSON.stringify(line) + '\n'));
            send({ total });
            let done = 0;
            try {
                await setup.migrate(() => send({ done: ++done }));
                send({ finished: true });
            } catch (e) {
                const message = (e instanceof Error ? e.message : String(e)).split('\n')[0] || 'something went wrong';
                send({ error: 'Setting up the tables stopped: ' + message + ' Fix that, then try again: it carries on where it stopped.' });
            }
            controller.close();
        },
    });

    return new StreamedResponse(stream, 200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
};

export const checkAddress: Handler = async (req) => {
    const refused = await before(req, 'address');
    if (refused !== null) return refused;

    const url = normalizeUrl(req.input('url'));
    if (url === null) {
        return json({ status: 'fail', lines: [{ status: 'fail', text: 'That isn’t a web address. Use one like https://panel.example.com.' }] }, 422);
    }

    return json(await AddressCheck.make().check(hostOf(url), req));
};

export const saveAddress: Handler = async (req) => {
    const refused = await before(req, 'address');
    if (refused !== null) return refused;

    if (addressEditable()) {
        const url = normalizeUrl(req.input('url'));
        if (url === null) return redirect('/install?step=address').withErrors({ url: 'That isn’t a web address. Use one like https://panel.example.com.' });

        const host = hostOf(url);
        const local = host === 'localhost' || filterIp(host);
        const file = env();
        const values = Object.fromEntries(
            Object.entries({
                APP_URL: url,
                APP_DOMAIN: host,
                SESSION_DOMAIN: local ? 'null' : '.' + host,
                SESSION_SECURE_COOKIE: url.startsWith('https://') ? 'true' : 'false',
            }).filter(([key]) => !file.managedElsewhere(key)),
        );
        save(values);
        setConfig({ 'app.url': url, 'app.domain': host });
    }

    req.session().put('install.done.address', true);

    return redirect('/install');
};

export const testMail: Handler = async (req) => {
    const refused = await before(req, 'mail');
    if (refused !== null) return refused;

    const validator = mailValidator(req, true);
    if (await validator.fails()) return json({ ok: false, message: validator.errors().first() }, 422);

    const validated = await validator.validated();
    const error = await new MailSetup().test(mailSettings(validated), String(validated.to));

    return json(error === null ? { ok: true, message: 'Sent. Check ' + String(validated.to) + ' (and its spam folder).' } : { ok: false, message: error });
};

export const saveMail: Handler = async (req) => {
    const refused = await before(req, 'mail');
    if (refused !== null) return refused;
    if (!mailEditable()) return redirect('/install?step=mail').withErrors({ host: 'Email is set outside the panel, so the installer can’t change it.' });

    const validator = mailValidator(req);
    if (await validator.fails()) return redirect('/install?step=mail').withErrors(validator.errors().toArray());

    const validated = await validator.validated();
    const settings = mailSettings(validated);
    const values = MailSetup.envValues(settings);
    // A blank password keeps the saved one, but only for the server it was saved for.
    if (!filled(validated.mail_password ?? null) && settings.password !== null) delete values.MAIL_PASSWORD;
    save(values);
    setConfig({ 'mail.default': 'smtp', 'mail.from.address': settings.from_address, 'mail.from.name': values.MAIL_FROM_NAME });
    // PHP reads the SMTP settings from .env on the next request; this process keeps its config.
    setConfig({
        'mail.mailers.smtp.scheme': values.MAIL_SCHEME === 'null' ? null : values.MAIL_SCHEME,
        'mail.mailers.smtp.host': settings.host,
        'mail.mailers.smtp.port': settings.port,
        'mail.mailers.smtp.username': settings.username,
        ...('MAIL_PASSWORD' in values ? { 'mail.mailers.smtp.password': settings.password } : {}),
    });

    req.session().put('install.done.mail', true);

    return redirect('/install');
};

export const skipMail: Handler = async (req) => {
    const refused = await before(req, 'mail');
    if (refused !== null) return refused;

    req.session().put('install.done.mail', true);

    return redirect('/install');
};

export const saveOwner: Handler = async (req) => {
    const refused = await before(req, 'owner');
    if (refused !== null) return refused;

    const validator = Validator.make(
        req.all(),
        { ...profileRules(), password: passwordRules(), workspace: ['required', 'string', 'max:64'] } as never,
        {},
        { workspace: 'workspace name' },
    );
    if (await validator.fails()) return redirect('/install?step=owner').withErrors(validator.errors().toArray());

    const owner = await validator.validated();
    req.session().put('install.owner', {
        name: owner.name,
        email: String(owner.email).trim().toLowerCase(),
        workspace: owner.workspace,
        slug: await workspaceSlugs().generate(String(owner.workspace), String(owner.email)),
        password: await Hash.make(String(owner.password)),
    });

    return redirect('/install');
};

export const finish: Handler = async (req) => {
    const refused = await before(req, 'done');
    if (refused !== null) return refused;

    const owner = req.session().get<{ name: string; email: string; workspace: string; slug: string; password: string }>('install.owner')!;
    if (await User.query().whereRaw(sql`lower(email) = ${owner.email.toLowerCase()}`).exists()) {
        return redirect('/install?step=owner').withErrors({ email: 'There’s an account with that email already.' });
    }

    const user = await transaction(async () => {
        const created = await User.query().create({ name: owner.name, email: owner.email, password: owner.password });
        await created.forceFill({ email_verified_at: now(), password_set_at: now(), dashboard_design: User.NEW_ACCOUNT_DASHBOARD }).save();
        await createWorkspace().create(created, owner.slug, owner.workspace);

        return created;
    });
    const installer = Installer.make();
    await installer.markSetUp();

    req.session().forget(['install', SESSION_KEY]);
    installer.handOver(req);
    await Auth.login(user);
    Cookie.queue(Cookie.forget(Installer.SESSION_COOKIE));

    try {
        await Artisan.call('queue:restart');
    } catch {
        // rescue(..., report: false)
    }

    return Inertia.location(route('dashboard'));
};

export const InstallController = { show, code, check, testDatabase, saveDatabase, migrate, checkAddress, saveAddress, testMail, saveMail, skipMail, saveOwner, finish };
