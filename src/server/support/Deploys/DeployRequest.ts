/**
 * App\Support\Deploys\DeployRequest (app/Support/Deploys/DeployRequest.php): the single entry
 * for every deploy: the rules a deploy request is checked against, the checks against the
 * machine (its daemon, Docker, the domain, the proxy, HTTPS), and the job it becomes.
 */
import { checkIp, filterIp } from '@/server/laravel/ip';
import { strval } from '@/server/laravel/php';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { validUrl } from '@/server/actions/Machines/CreateJoinCommand';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { Placement } from '@/server/support/Projects/Placement';
import type { ServiceTemplate } from '@/server/support/ServiceTemplates/ServiceTemplate';
import type { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import { BuildSettings } from './BuildSettings';
import { EnvFile } from './EnvFile';
import { GitRemote } from './GitRemote';
import { DeployRequestPatterns } from './patterns';
import { blank, filled, isRecord, parseUrl, pregMatch, values } from './php';

type Bag = Record<string, unknown>;

const PHP_VERSIONS = ['7.4', '8.0', '8.1', '8.2', '8.3', '8.4'];

// DeployOnPush::BRANCH_PATTERN
const BRANCH_PATTERN = '#^(?!/|.*/$|.*\\.\\.|.*//)[A-Za-z0-9._/-]{1,200}$#';

/** preg_quote($value, '/'). */
function preg_quote(value: string): string {
    return value.replace(/[.\\+*?[^\]$(){}=!<>|:\-#/\0]/g, (c) => (c === '\0' ? '\\000' : `\\${c}`));
}

export class DeployRequest {
    static readonly phpClass = 'App\\Support\\Deploys\\DeployRequest';

    static readonly DOMAIN_PATTERN = DeployRequestPatterns.DOMAIN_PATTERN;

    static readonly SERVICE_PATTERN = DeployRequestPatterns.SERVICE_PATTERN;

    static readonly COMMIT_PATTERN = DeployRequestPatterns.COMMIT_PATTERN;

    static readonly COMPOSE_FILE_PATTERN = DeployRequestPatterns.COMPOSE_FILE_PATTERN;

    static bareDomain(domain: unknown): unknown {
        return typeof domain === 'string'
            ? domain
                  .trim()
                  .toLowerCase()
                  .replace(/^[a-z]+:\/\//i, '')
                  .replace(/[/?#][\s\S]*$/, '')
                  .replace(/:\d+$/, '')
            : domain;
    }

    static gitRules(): Record<string, unknown[]> {
        return {
            service: ['required', 'string', 'max:63', `regex:${DeployRequest.SERVICE_PATTERN}`],
            repo: ['required', 'string', 'max:500', DeployRequest.repoRule()],
            commit: ['required', 'string', `regex:${DeployRequest.COMMIT_PATTERN}`],
            port: ['required', 'integer', 'between:1,65535'],
            health_path: ['required', 'string', 'max:200', 'regex:/^\\/[\\x21-\\x7e]*$/'],
            domain: ['nullable', 'string', 'max:253', `regex:${DeployRequest.DOMAIN_PATTERN}`],
            wildcard: ['sometimes', 'boolean'],
            proxy: ['nullable', 'string', Rule.in(Object.keys(Machine.PROXIES))],
            https: ['sometimes', 'nullable', 'boolean'],
            base_dir: ['nullable', 'string', 'max:200', `regex:${DeployRequestPatterns.BASE_DIR_PATTERN}`],
        };
    }

    static templateRules(template: ServiceTemplate): Record<string, unknown[]> {
        return {
            service: ['required', 'string', 'max:63', `regex:${DeployRequest.SERVICE_PATTERN}`],
            port: ['nullable', 'integer', 'between:1,65535'],
            repo: [template.isApp() ? 'required' : 'nullable', 'string', 'max:500', DeployRequest.repoRule()],
            commit: [template.isApp() ? 'required' : 'nullable', 'string', `regex:${DeployRequest.COMMIT_PATTERN}`],
            health_path: ['nullable', 'string', 'max:200', 'regex:/^\\/[\\x21-\\x7e]*$/'],
            domain: ['nullable', 'string', 'max:253', `regex:${DeployRequest.DOMAIN_PATTERN}`],
            wildcard: ['sometimes', 'boolean'],
            proxy: ['nullable', 'string', Rule.in(Object.keys(Machine.PROXIES))],
            https: ['sometimes', 'nullable', 'boolean'],
            env: ['nullable', 'array'],
            'env.*': ['nullable', 'string', `max:${EnvFile.MAX_VALUE_BYTES}`],
            extra_env: ['nullable', 'string', `max:${EnvFile.MAX_BYTES}`],
            build: ['sometimes', 'nullable', 'array'],
            ...BuildSettings.rules('build.'),
            ...BuildSettings.flagRules(),
            branch: ['sometimes', 'nullable', 'string', 'max:200', `regex:${BRANCH_PATTERN}`],
            free_address: ['sometimes', 'boolean'],
            php: ['nullable', 'string', Rule.in(PHP_VERSIONS)],
            // Nullable either way: the dialog sends null for templates that don't
            // use it, and prohibited still turns down an actual path.
            compose_file: ['nullable', ...(template.composeFromRepo() ? [] : ['prohibited']), 'string', 'max:200', `regex:${DeployRequest.COMPOSE_FILE_PATTERN}`],
            // A Compose file is named by its path instead, so only builds take a folder.
            base_dir: [
                'nullable',
                ...(template.isApp() && !template.composeFromRepo() ? [] : ['prohibited']),
                'string',
                'max:200',
                `regex:${DeployRequestPatterns.BASE_DIR_PATTERN}`,
            ],
        };
    }

    static templateMessages(): Record<string, string> {
        return {
            ...BuildSettings.messages('build.'),
            'branch.regex': 'That isn’t a branch name.',
            'env.*.max': 'A setting can be at most 64 KB.',
            'extra_env.max': 'That’s more than 512 KB of settings. Paste fewer at a time.',
        };
    }

    /** A template that needs a newer daemon (Railpack, a prebuilt image) is turned down on an older one, saying what to do. */
    static assertTemplateSupported(machine: Machine, template: ServiceTemplate): void {
        if (template.needsDeployBuild() && !DaemonJobQueue.canDeployBuild(machine)) {
            throw ValidationException.withMessages({
                template: `${machine.name}’s daemon is too old to ${template.isImage() ? 'run a prebuilt image' : 'build an app without a Dockerfile'}. It updates itself, or run “sudo serverosd update” on the server, then deploy again.`,
            });
        }
    }

    /** A web app with no domain gets a free address on a newer daemon, when the machine has a public IPv4 address: <name>.<ip>.sslip.io. */
    static freeDomain(machine: Machine, template: ServiceTemplate, data: Bag): string | null {
        if (
            filled(data.domain) ||
            (data.free_address ?? true) === false ||
            !template.web ||
            !(template.isApp() || template.isImage()) ||
            !DaemonJobQueue.canDeployBuild(machine)
        ) {
            return null;
        }
        const base = DeployRequest.freeAddressBase(machine);

        return base === null || typeof data.service !== 'string' ? null : `${data.service}.${base}`;
    }

    /**
     * Two apps on one machine can't share a domain: the second would take the first one's site
     * over. Redeploying the same app is fine.
     *
     * @throws ValidationException
     */
    static async assertDomainFree(machine: Machine, domain: string | null, service: string, field = 'domain'): Promise<void> {
        if (blank(domain)) return;
        await DeployRequest.assertDomainsFree(machine, { [String(domain)]: field }, service);
    }

    /** assertDomainFree for several domains, reading the machine's deploys once (each domain and the field its error goes on). */
    static async assertDomainsFree(machine: Machine, fields: Record<string, string>, service: string): Promise<void> {
        if (Object.keys(fields).length === 0) return;
        const owners = await DeployRequest.domainOwners(machine, service);
        for (const [domain, field] of Object.entries(fields)) {
            const owner = owners[domain.toLowerCase()] ?? null;
            if (owner !== null) {
                throw ValidationException.withMessages({ [field]: `${domain} is already ${owner}’s domain on ${machine.name}. Give this one another, or move ${owner} first.` });
            }
        }
    }

    /** The other app on the machine that serves a domain now, if any. */
    static async domainOwner(machine: Machine, domain: string, except: string): Promise<string | null> {
        return (await DeployRequest.domainOwners(machine, except))[domain.toLowerCase()] ?? null;
    }

    /** Every domain the other live apps on the machine serve, and which app. */
    static async domainOwners(machine: Machine, except: string): Promise<Record<string, string>> {
        const jobs = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'deploy')
            .where('service', '!=', except)
            .whereNotNull('service')
            .whereIn('state', ['queued', 'running', 'succeeded'])
            .latest()
            .get();
        const groups = new Map<string, DaemonJob[]>();
        for (const job of jobs) {
            const key = String(job.service);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(job);
        }
        const owners: Record<string, string> = {};
        for (const [app, deploys] of groups) {
            const latest = deploys[0] ?? null;
            const live = latest !== null && (latest.isActive() || Placement.containers(machine, app).length > 0);
            if (!live) continue;
            const job = isRecord(latest.command) && isRecord(latest.command.job) ? latest.command.job : {};
            for (const domain of values(job.domains ?? []).filter((d): d is string => typeof d === 'string')) {
                owners[domain.toLowerCase()] ??= app;
            }
        }

        return owners;
    }

    /**
     * Where a domain is named as a whole host in a value: in https://acme.io/x or user@acme.io,
     * but not in www.acme.io or acme.io.example.com. A PHP pattern (use pcre()).
     */
    static hostPattern(domain: string): string {
        return `/(?<![a-z0-9.-])${preg_quote(domain)}(?![a-z0-9-]|\\.[a-z0-9])/i`;
    }

    static assertBaseDir(machine: Machine, baseDir: string | null | undefined): void {
        if (filled(baseDir) && !DaemonJobQueue.canBuildFromFolder(machine)) {
            throw ValidationException.withMessages({
                base_dir: `${machine.name}’s daemon is too old to build an app from a folder of its repository. It updates itself, or run “sudo serverosd update” on the server, then deploy again.`,
            });
        }
    }

    static withBaseDir(job: Bag, baseDir: string | null | undefined): Bag {
        return filled(baseDir) ? { ...job, base_dir: baseDir } : job;
    }

    static assertComposeFromRepo(machine: Machine, template: ServiceTemplate): void {
        if (template.composeFromRepo() && !DaemonJobQueue.canComposeFromRepo(machine)) {
            throw ValidationException.withMessages({
                form: `${machine.name}’s daemon is too old to run a Compose file from a repository. It updates itself, or run “sudo serverosd update” on the server, then deploy again.`,
            });
        }
    }

    /**
     * A free address for a machine with a public IPv4 address, from sslip.io: any name under
     * 203-0-113-5.sslip.io resolves to 203.0.113.5.
     */
    static freeAddressBase(machine: Machine): string | null {
        const ip = strval(machine.ip_address ?? '');
        if (!filterIp(ip, { v4: true, noPriv: true, noRes: true }) || checkIp(ip, ['100.64.0.0/10', '192.0.0.0/24', '198.18.0.0/15'])) {
            return null;
        }

        return `${ip.replaceAll('.', '-')}.sslip.io`;
    }

    static domains(domain: string | null | undefined, wildcard = false): string[] {
        if (blank(domain)) return [];
        const lower = String(domain).toLowerCase();

        return wildcard ? [lower, `*.${lower}`] : [lower];
    }

    static isWildcard(domains: unknown[]): boolean {
        const first = domains[0] ?? null;

        return typeof first === 'string' && domains.includes(`*.${first}`);
    }

    static plainDomains(domains: unknown[]): string[] {
        return domains.filter((domain): domain is string => typeof domain === 'string' && !domain.startsWith('*.'));
    }

    static assertWildcard(machine: Machine, domain: string | null | undefined, wildcard: boolean, field = 'wildcard'): void {
        if (!wildcard) return;
        if (blank(domain)) {
            throw ValidationException.withMessages({ [field]: 'Add a domain first: wildcard subdomains sit under it.' });
        }
        if (!DaemonJobQueue.canWildcard(machine)) {
            throw ValidationException.withMessages({ [field]: 'This machine’s daemon is too old for wildcard subdomains. It updates itself, or run “sudo serverosd update” on the server.' });
        }
    }

    /** The proxy a deploy asks for, when it has a domain for one to serve and isn't the one the machine already uses. Null keeps it as it is. */
    static proxy(machine: Machine, domain: string | null | undefined, proxy: string | null | undefined): string | null {
        if (blank(domain)) return null;

        const current = machine.proxy ?? 'caddy';
        const effective = blank(proxy) ? current : String(proxy);
        if (effective === 'none') {
            if (!DaemonJobQueue.canUseExternalProxy(machine)) {
                throw ValidationException.withMessages({ proxy: `${machine.name}’s daemon is too old to deploy without a reverse proxy. It updates itself, or run “sudo serverosd update” on the server.` });
            }
        } else {
            DeployRequest.assertPortsFree(machine, effective, current);
        }

        if (blank(proxy) || proxy === current) return null;
        if (!DaemonJobQueue.canChooseProxy(machine)) {
            throw ValidationException.withMessages({ proxy: `${machine.name}’s daemon is too old to switch reverse proxy. It updates itself, or run “sudo serverosd update” on the server.` });
        }

        return String(proxy);
    }

    /**
     * Refuse to provision a proxy while something else is listening on 80 or 443. The program is
     * not stopped. A listener we cannot name is left for the daemon, which sees the live ports.
     */
    private static assertPortsFree(machine: Machine, proxy: string, current: string): void {
        const held = DeployRequest.portsHeld(machine, proxy, current);
        if (held.size === 0) return;

        const who = [...held].map(([port, name]) => `${name} is using port ${port}`).join(' and ');
        const next = DaemonJobQueue.canUseExternalProxy(machine)
            ? 'Choose None as the reverse proxy and point your tunnel or proxy at the app’s port, or free ports 80 and 443.'
            : 'Free ports 80 and 443, or update this machine’s daemon and choose None. It updates itself, or run “sudo serverosd update” on the server.';

        throw ValidationException.withMessages({ proxy: `${who}. ServerOS will not stop it. ${next}` });
    }

    /** What listens on 80 and 443, by port, other than the proxy asked for and the one the machine has. */
    static portsHeld(machine: Machine, proxy: string, current: string): Map<number, string> {
        const listeners = (machine.inventory as Bag | null)?.listeners ?? null;
        if (listeners === null || typeof listeners !== 'object') return new Map();

        const held = new Map<number, string>();
        for (const listener of values(listeners)) {
            if (!isRecord(listener)) continue;
            const port = Math.trunc(Number(listener.port ?? 0)) || 0;
            if (![80, 443].includes(port)) continue;
            const name = DeployRequest.listenerName(listener);
            if (name === null || DeployRequest.proxyOwns(name, proxy) || DeployRequest.proxyOwns(name, current)) continue;
            held.set(port, name);
        }

        return held;
    }

    private static listenerName(listener: Bag): string | null {
        const source = listener.exe ?? listener.cmdline ?? null;
        if (typeof source !== 'string' || source === '') return null;
        const token = source.replaceAll('\t', ' ').split(' ', 1)[0];
        if (token === '') return null;
        const trimmed = token.replace(/\/+$/, '');
        const base = trimmed.slice(trimmed.lastIndexOf('/') + 1);

        return base === '' ? null : base;
    }

    private static proxyOwns(name: string, proxy: string): boolean {
        switch (proxy) {
            case 'caddy':
                return name === 'caddy';
            case 'nginx':
                return name === 'nginx';
            case 'apache':
                return name === 'apache2' || name === 'httpd';
            case 'traefik':
                return name === 'traefik';
            default:
                return false;
        }
    }

    static withProxy(job: Bag, proxy: string | null): Bag {
        return proxy === null ? job : { ...job, proxy };
    }

    /** Whether a deploy with a domain serves it over HTTPS, when it says. Null leaves it to the daemon. */
    static https(machine: Machine, domain: string | null | undefined, https: unknown): boolean | null {
        if (blank(domain) || https === null || https === undefined) return null;
        const on = !(https === false || https === 0 || https === '0' || https === '' || https === 'false');
        if (!DaemonJobQueue.canChooseHttps(machine)) {
            if (!on) {
                throw ValidationException.withMessages({ https: `${machine.name}’s daemon is too old to serve a domain without HTTPS. It updates itself, or run “sudo serverosd update” on the server.` });
            }

            return null;
        }

        return on;
    }

    static withHttps(job: Bag, https: boolean | null): Bag {
        return https === null ? job : { ...job, https };
    }

    // An HTTPS address, or an SSH one fetched with the app's deploy key.
    private static repoRule() {
        return (_attribute: string, value: unknown, fail: (message: string) => void): void => {
            if (!GitRemote.isSsh(value) && !validUrl(value)) {
                fail('Use the repository’s HTTPS address, or its SSH one for a private repository with a deploy key.');
            }
        };
    }

    /**
     * An SSH repository is fetched with the app's deploy key, and its commit comes from the
     * machine (the panel can't read it), so it must be given.
     */
    static assertRepo(repo: string, commit: string | null = null): void {
        if (!GitRemote.isSsh(repo)) {
            DeployRequest.assertPublicRepo(repo);
            return;
        }
        if (commit === null || !pregMatch(DeployRequest.COMMIT_PATTERN, commit)) {
            throw ValidationException.withMessages({ commit: 'An SSH repository deploys a commit the machine has looked up with its deploy key: add the key, then look up the branch first.' });
        }
    }

    static assertPublicRepo(repo: string): void {
        const parts = parseUrl(repo);
        if (parts === null || (parts.scheme ?? null) !== 'https' || !parts.host || parts.user !== undefined || parts.pass !== undefined) {
            throw ValidationException.withMessages({ repo: 'Use an HTTPS Git repository address, without a password or token in it.' });
        }
    }

    static async assertDocker(machine: Machine, user: User | null = null): Promise<void> {
        if (machine.hasDocker() !== false) return;

        const rescanning = user !== null && (await DaemonJobQueue.make().rescan(machine, user)) !== null;

        // A newer daemon installs Docker itself, from the dashboard.
        if (DaemonJobQueue.canDeployBuild(machine)) {
            throw ValidationException.withMessages({
                docker: rescanning
                    ? `Docker isn’t showing on ${machine.name} yet, so ServerOS is checking the machine again now. If you’ve just installed it, deploy again in a few seconds. If not, install it here first.`
                    : `Docker isn’t installed on ${machine.name}. Install it here first (it takes a few minutes), then deploy again.`,
            });
        }

        throw ValidationException.withMessages({
            form: rescanning
                ? `Docker isn’t showing on ${machine.name} yet, so ServerOS is checking the machine again now. If you’ve just installed it, deploy again in a few seconds. If not, run \`curl -fsSL https://get.docker.com | sh\` on it as root first.`
                : `Docker isn’t installed on ${machine.name}. Run \`curl -fsSL https://get.docker.com | sh\` on it as root, then deploy again.`,
        });
    }

    /** The plain job for a repository with its own Dockerfile. `env` is a map ({} on the wire). */
    static gitJob(data: Bag): Bag {
        return {
            type: 'deploy',
            service: data.service,
            repo: data.repo,
            commit: strval(data.commit).toLowerCase(),
            dockerfile: 'Dockerfile',
            env: {},
            health: { path: data.health_path, expected_status: 200, timeout_secs: 30, retries: 5 },
            domains: DeployRequest.domains((data.domain as string | null | undefined) ?? null, Boolean(data.wildcard ?? false) && data.wildcard !== '0'),
            port: Math.trunc(Number(data.port)),
        };
    }

    /**
     * A repository's own Dockerfile, deployed with build settings: on a daemon that reads them, a
     * custom app's defaults with what the request's `build` changes. An older daemon gets the
     * plain job, and is told what it can't do.
     */
    static async gitBuild(machine: Machine, job: Bag, data: Bag): Promise<Bag> {
        const build = isRecord(data.build) ? data.build : {};
        const flags = (data.env_flags ?? null) === null ? {} : (data.env_flags as Bag);
        const isNew = DaemonJobQueue.canDeployBuild(machine);

        let settings = BuildSettings.fromSpec(job);
        if (isNew) {
            settings.health = { ...BuildSettings.CUSTOM_HEALTH, path: strval((job.health as Bag | undefined)?.path ?? '/') };
            settings.network = BuildSettings.NETWORK;
        } else if (Object.keys(build).length === 0 && Object.keys(flags).length === 0) {
            return job;
        }
        settings = settings.with(build).withFlags(flags, []);
        await settings.check(machine, 'build.');

        return settings.applyValues(settings.apply(job, isNew), {}, isNew, isNew);
    }

    static templateResult(deployment: TemplateDeployment, data: Bag): Bag {
        const template = deployment.template;
        const machine = deployment.machine;
        const port = deployment.port;

        return {
            template: template.name,
            generated: deployment.generated,
            kept: deployment.kept,
            url: template.web && (filled(data.domain) || (port !== null && machine.localAddress(port) !== null)) ? deployment.url : null,
            localUrl: template.web && !template.isApp() && port !== null ? `http://127.0.0.1:${port}` : null,
            tunnel:
                template.web && !template.isApp() && port !== null && filled(machine.ip_address) && machine.localAddress(port) === null
                    ? `ssh -N -L ${port}:127.0.0.1:${port} root@${machine.ip_address}`
                    : null,
            port,
            notes: template.notesFor(machine),
            domain: template.web && filled(data.domain) ? String(data.domain) : null,
        };
    }
}
