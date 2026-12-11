/**
 * App\Support\Deploys\SiteSwitches (app/Support/Deploys/SiteSwitches.php): an app's site
 * switches: a maintenance page, a password in front of the site, a www redirect and path
 * redirects. Kept with the machine's app settings and sent to the daemon as a site_options
 * job, which applies them at once (no redeploy) and keeps them through later deploys.
 *
 * The password is only ever stored and sent as a bcrypt hash ($2y$, like password_hash), and
 * never shown again.
 */
import { make as hashMake } from '@/server/laravel/hash';
import { ValidationException, Validator } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DeployRequest } from './DeployRequest';

type Bag = Record<string, unknown>;

export interface Redirect {
    from: string;
    to: string;
    permanent: boolean;
}

export interface StoredSite {
    maintenance: boolean;
    maintenance_html: string | null;
    user: string | null;
    hash: string | null;
    www_redirect: boolean;
    redirects: Redirect[];
}

const isRecord = (v: unknown): v is Bag => v !== null && typeof v === 'object' && !Array.isArray(v);
const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : isRecord(v) ? Object.values(v) : v === null || v === undefined ? [] : [v]);
const truthy = (v: unknown): boolean => !(v === false || v === null || v === undefined || v === 0 || v === '' || v === '0' || (Array.isArray(v) && v.length === 0));

export class SiteSwitches {
    static readonly KIND = 'site_options';
    static readonly MAX_REDIRECTS = 50;
    static readonly MAX_PAGE_BYTES = 262144;
    static readonly USER_PATTERN = '/^[A-Za-z0-9._@-]{1,64}$/';
    /** An exact path: letters, numbers and - . _ ~ /, never under the certificate challenge folder. */
    static readonly FROM_PATTERN = '#^/(?!\\.well-known/acme-challenge/)(?!.*//)(?!(?:.*/)?\\.\\.(?:/|$))[A-Za-z0-9._~/-]{1,499}$#';
    /** A path on the same site or a full http(s) address, without spaces, quotes, %, $, {} or #. */
    static readonly TO_PATTERN = '#^(?:https?://[A-Za-z0-9._~/:?&=+@!,*()-]+|/(?!/)[A-Za-z0-9._~/:?&=+@!,*()-]*)$#';

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    static make(): SiteSwitches {
        return new SiteSwitches();
    }

    private static settingsOf(machine: Machine, app: string): Bag {
        const settings = (machine.app_settings ?? {}) as Bag;
        return isRecord(settings[app]) ? (settings[app] as Bag) : {};
    }

    /** What's kept for an app, hash included. */
    static stored(machine: Machine, app: string): StoredSite {
        const raw = SiteSwitches.settingsOf(machine, app).site;
        const site: Bag = isRecord(raw) ? raw : {};
        const redirects: Redirect[] = [];
        for (const redirect of values(site.redirects)) {
            if (isRecord(redirect) && typeof redirect.from === 'string' && typeof redirect.to === 'string') {
                redirects.push({ from: redirect.from, to: redirect.to, permanent: truthy(redirect.permanent ?? true) });
            }
        }

        return {
            maintenance: truthy(site.maintenance ?? false),
            maintenance_html: typeof site.maintenance_html === 'string' && site.maintenance_html !== '' ? site.maintenance_html : null,
            user: typeof site.user === 'string' ? site.user : null,
            hash: typeof site.hash === 'string' ? site.hash : null,
            www_redirect: truthy(site.www_redirect ?? false),
            redirects,
        };
    }

    /** What the app's page and MCP see: never the hash. */
    static async props(machine: Machine, app: string, domains: unknown[]): Promise<Bag> {
        const stored = SiteSwitches.stored(machine, app);
        const domain = DeployRequest.plainDomains(values(domains).filter((d): d is string => typeof d === 'string'))[0] ?? null;
        let job: Bag | null = null;
        const jobId = SiteSwitches.settingsOf(machine, app).site_job;
        const record = typeof jobId === 'string' ? await DaemonJob.query().where('machine_id', machine.id).find(jobId) : null;
        if (record !== null) {
            const error = record.error as unknown;
            job = { id: record.id, state: record.isStale() ? 'stale' : record.state, error: isRecord(error) || Array.isArray(error) ? String((error as Bag).message ?? '') : null };
        }

        return {
            maintenance: stored.maintenance,
            customPage: stored.maintenance_html !== null,
            password: stored.hash !== null,
            user: stored.hash !== null ? stored.user : null,
            wwwRedirect: stored.www_redirect,
            wwwName: domain === null ? null : SiteSwitches.counterpart(domain),
            domain,
            redirects: stored.redirects,
            supported: DaemonJobQueue.canSetSiteOptions(machine),
            job,
        };
    }

    /** The name a www redirect sends to the domain: www.<domain>, or the bare name for a www domain. */
    static counterpart(domain: string): string | null {
        if (domain.startsWith('*.')) return null;
        if (domain.startsWith('www.')) {
            const bare = domain.slice(4);
            return bare.includes('.') ? bare : null;
        }

        return 'www.' + domain;
    }

    /** The fields a change can have. */
    static fields(): string[] {
        return Object.keys(SiteSwitches.rules()).filter((key) => !key.includes('.'));
    }

    static rules(): Record<string, unknown[]> {
        return {
            maintenance: ['sometimes', 'boolean'],
            maintenance_page: ['sometimes', 'nullable', 'string', 'max:' + SiteSwitches.MAX_PAGE_BYTES],
            password_protect: ['sometimes', 'boolean'],
            username: ['sometimes', 'nullable', 'string', 'regex:' + SiteSwitches.USER_PATTERN],
            password: ['sometimes', 'nullable', 'string', 'min:8', 'max:200'],
            www_redirect: ['sometimes', 'boolean'],
            redirects: ['sometimes', 'array', 'max:' + SiteSwitches.MAX_REDIRECTS],
            'redirects.*.from': ['required', 'string', 'regex:' + SiteSwitches.FROM_PATTERN, 'distinct'],
            'redirects.*.to': ['required', 'string', 'max:2000', 'regex:' + SiteSwitches.TO_PATTERN],
            'redirects.*.permanent': ['sometimes', 'boolean'],
        };
    }

    static messages(): Record<string, string> {
        return {
            'username.regex': 'Use letters, numbers and . _ - @ in the username.',
            'redirects.*.from.regex': 'Redirect an exact path, like /old-page: letters, numbers and - . _ ~ / only.',
            'redirects.*.from.distinct': 'That path is redirected twice.',
            'redirects.*.to.regex': 'Send it to a path like /new-page or a full https:// address, without spaces, quotes, %, $ or #.',
            'maintenance_page.max': 'The maintenance page can be up to 256 KB.',
        };
    }

    /**
     * Applies a change (only the keys given) and sends the result to the machine. Returns the
     * queued job.
     *
     * @throws ValidationException when the input doesn't make sense
     * @throws RuntimeException when the machine can't take it now
     */
    async update(machine: Machine, app: string, user: User, given: Bag): Promise<DaemonJob> {
        const input = (await Validator.make(given, SiteSwitches.rules() as never, SiteSwitches.messages()).validate()) as Bag;

        const { AppVersionController } = await import('@/server/http/controllers/AppVersionController');
        const last = await AppVersionController.lastDeployOf(machine, app);
        if (last === null) throw new RuntimeException('This service wasn’t deployed from code.');
        const spec = ((last.command ?? {}) as Bag).job;
        const domains = values(isRecord(spec) ? spec.domains : []).filter((d): d is string => typeof d === 'string');
        if (DeployRequest.plainDomains(domains).length === 0) throw ValidationException.withMessages({ domain: ['Give the app a domain first.'] });
        if (!DaemonJobQueue.canSetSiteOptions(machine)) {
            throw new RuntimeException(machine.name + '’s daemon is too old for these. It updates itself, or run “sudo serverosd update” on the server.');
        }
        const reason = await this.queue.unavailable(machine);
        if (reason !== null) throw new RuntimeException(reason);
        if (await SiteSwitches.changing(machine, app)) throw new RuntimeException('The last change to this site is still being applied. Try again in a moment.');

        const before = SiteSwitches.stored(machine, app);
        const next: StoredSite = { ...before, redirects: [...before.redirects] };
        const has = (key: string): boolean => Object.hasOwn(input, key);
        if (has('maintenance')) next.maintenance = truthy(input.maintenance);
        if (has('maintenance_page')) {
            const html = typeof input.maintenance_page === 'string' ? input.maintenance_page : '';
            next.maintenance_html = html.trim() === '' ? null : html;
        }
        if (has('www_redirect')) next.www_redirect = truthy(input.www_redirect);
        if (has('redirects')) {
            next.redirects = values(input.redirects).map((r) => {
                const row = r as Bag;
                return { from: String(row.from), to: String(row.to), permanent: truthy(row.permanent ?? true) };
            });
        }

        const protect = has('password_protect') ? truthy(input.password_protect) : before.hash !== null;
        const password = typeof input.password === 'string' && input.password !== '' ? input.password : null;
        const username = typeof input.username === 'string' && input.username !== '' ? input.username : null;
        if (!protect) {
            next.user = null;
            next.hash = null;
        } else {
            next.user = username ?? before.user ?? 'admin';
            if (password !== null) {
                next.hash = await hashMake(password);
            } else if (before.hash === null) {
                throw ValidationException.withMessages({ password: ['Choose a password of at least 8 characters.'] });
            }
        }

        if (JSON.stringify(next) === JSON.stringify(before)) throw ValidationException.withMessages({ site: ['Nothing changed.'] });

        const record = await this.queue.queue(machine, user, SiteSwitches.KIND, SiteSwitches.job(app, next), app, 120);

        // Read again under the row lock, so a save made since the machine was loaded is kept.
        const { AppScaling } = await import('./AppScaling');
        await AppScaling.changeSettings(machine, app, (settings) => ({ ...settings, site: next, site_job: record.id }));

        // Fan out password protection, maintenance mode, and redirects to any active edge/multi-entry proxies.
        const { AppLoadBalancing } = await import('./LoadBalancing/AppLoadBalancing');
        await AppLoadBalancing.make().syncIfActive(machine, app, user);

        await Activity.record(machine.workspace_id, 'app.site', app, machine, user, SiteSwitches.changes(before, next));

        return record;
    }

    /** Whether a change to this site is still on its way. */
    static async changing(machine: Machine, app: string): Promise<boolean> {
        const jobId = SiteSwitches.settingsOf(machine, app).site_job;
        if (typeof jobId !== 'string') return false;
        const job = await DaemonJob.query().where('machine_id', machine.id).find(jobId);

        return job !== null && job.isActive() && !job.isStale();
    }

    /** The daemon's job for a set of switches. */
    static job(app: string, stored: StoredSite): Bag {
        const options: Bag = { maintenance: stored.maintenance, www_redirect: stored.www_redirect };
        if (stored.maintenance_html !== null) options.maintenance_html = stored.maintenance_html;
        if (stored.hash !== null && stored.user !== null) options.basic_auth = { user: stored.user, hash: stored.hash };
        if (stored.redirects.length > 0) options.redirects = stored.redirects;

        return { type: SiteSwitches.KIND, service: app, options };
    }

    /** What changed, for the activity line: never the password or its hash. */
    private static changes(before: StoredSite, next: StoredSite): Bag {
        const changes: Bag = {};
        if (before.maintenance !== next.maintenance) changes.maintenance = next.maintenance;
        if (before.maintenance_html !== next.maintenance_html) changes.page = next.maintenance_html !== null;
        if ((before.hash !== null) !== (next.hash !== null)) changes.password = next.hash !== null;
        else if (before.hash !== next.hash || before.user !== next.user) changes.password_changed = true;
        if (before.www_redirect !== next.www_redirect) changes.www = next.www_redirect;
        if (JSON.stringify(before.redirects) !== JSON.stringify(next.redirects)) changes.redirects = next.redirects.length;

        return changes;
    }
}
