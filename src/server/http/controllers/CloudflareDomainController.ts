/**
 * App\Http\Controllers\CloudflareDomainController: an app's domains at a connected
 * Cloudflare account. Point one at its machine now, choose whether it's proxied, and
 * purge the cache.
 */
import { Gate } from '@/server/auth/gate';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { IntegrationDnsRecord } from '@/server/models/IntegrationDnsRecord';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { DomainCheck } from '@/server/support/Domains/DomainCheck';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { asList, asRecord } from '@/server/support/Integrations/php';
import type { Request } from '../Request';
import { abort, abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { point: Audited, proxied: Audited, purge: Audited, purgeSetting: Audited };

async function authorizeFor(workspace: Workspace, machine: Machine): Promise<void> {
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
}

async function servedDomains(machine: Machine, service: string): Promise<string[]> {
    const deploy = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', service).where('state', 'succeeded').latest().first();

    return asList(asRecord(asRecord(deploy?.command).job).domains ?? []).filter((d): d is string => typeof d === 'string');
}

function service(req: Request): string {
    return String(req.routeParameter<string>('service'));
}

export const point: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);
    const raw = req.input('domain');
    if (typeof raw === 'string') req.merge({ domain: DeployRequest.bareDomain(raw) });
    const data = await req.validate(
        {
            domain: ['required', 'string', 'max:253', `regex:${DeployRequest.DOMAIN_PATTERN}`],
            wildcard: ['sometimes', 'boolean'],
            service: ['required', 'string', 'max:63', `regex:${DeployRequest.SERVICE_PATTERN}`],
            proxied: ['sometimes', 'nullable', 'boolean'],
        },
        { 'domain.regex': __('Enter a domain like app.example.com.') },
    );
    const domain = String(data.domain);
    const wildcard = toBool(data.wildcard ?? false);
    const dns = CloudflareDns.make();
    const check = DomainCheck.make();

    const hostnames = DeployRequest.domains(domain, wildcard);
    if ((await dns.zoneFor(workspace.id, domain)) === null) {
        throw ValidationException.withMessages({ domain: __(':domain isn’t in a connected Cloudflare account.', { domain }) });
    }

    const proxied = 'proxied' in data && data.proxied !== null && data.proxied !== undefined ? toBool(data.proxied) : null;
    const rows = await dns.point(machine, String(data.service), hostnames, proxied, req.user<User>());
    if (!AuditContext.recorded()) AuditContext.nothingChanged();

    const failed = rows.find((row) => row.status === IntegrationDnsRecord.FAILED) ?? null;
    const result: Record<string, unknown> = { ...(await check.check(machine, domain)), cloudflare: await dns.checkInfo(machine, domain) };
    if (wildcard) {
        result.wildcard = { ...(await check.checkWildcard(machine, domain)), cloudflare: await dns.checkInfo(machine, '*.' + domain) };
    }

    return json({ ...result, error: failed?.error ?? null }, failed === null ? 200 : 422);
};

function toBool(value: unknown): boolean {
    return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}

export const proxied: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const app = service(req);
    await authorizeFor(workspace, machine);
    const data = await req.validate({
        hostname: ['required', 'string', 'max:253'],
        proxied: ['required', 'boolean'],
    });
    const dns = CloudflareDns.make();
    const hostname = String(data.hostname).toLowerCase();
    const row = (await dns.rowsOf(machine, app)).find((r) => r.hostname === hostname) ?? abort(404);
    const want = toBool(data.proxied);

    if (row.proxied === want) {
        AuditContext.nothingChanged();

        return json({ record: await CloudflareDns.props(row, machine, app) });
    }
    try {
        await dns.setProxied(row, want);
    } catch (e) {
        if (e instanceof IntegrationFailed) return json({ error: e.message }, 422);
        throw e;
    }
    await Activity.record(workspace, 'app.dns_proxied', app, machine, req.user<User>(), { domain: row.hostname, proxied: want, provider: 'Cloudflare' });

    return json({ record: await CloudflareDns.props(row, machine, app) });
};

export const purge: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const app = service(req);
    await authorizeFor(workspace, machine);
    const domains = await servedDomains(machine, app);

    const result = await CloudflareDns.make().purge(machine, app, domains);
    if (result.hosts.length === 0) {
        AuditContext.nothingChanged();

        return json({ error: result.error }, 422);
    }
    await Cache.put(CloudflareDns.purgeKey(machine, app), { ...result, at: now().toIso8601String(), auto: false }, now().addDays(30));
    await Activity.record(workspace, 'app.cache_purge', app, machine, req.user<User>(), { hosts: result.hosts, provider: 'Cloudflare' });

    return json({ ...result, lastPurge: await CloudflareDns.lastPurge(machine, app) }, result.error === null ? 200 : 207);
};

export const purgeSetting: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const app = service(req);
    await authorizeFor(workspace, machine);
    abortIf((await servedDomains(machine, app)).length === 0, 404, 'This app has no domain.');
    const on = toBool((await req.validate({ on: ['required', 'boolean'] })).on);

    if (CloudflareDns.purgesAfterDeploy(machine, app) === on) {
        AuditContext.nothingChanged();

        return json({ purgeAfterDeploy: on });
    }
    const settings = { ...asRecord(machine.app_settings ?? {}) };
    settings[app] = { ...asRecord(settings[app] ?? {}), purge_cloudflare: on };
    await machine.forceFill({ app_settings: settings }).save();
    await Activity.record(workspace, 'app.cache_purge_setting', app, machine, req.user<User>(), { on, provider: 'Cloudflare' });

    return json({ purgeAfterDeploy: on });
};
