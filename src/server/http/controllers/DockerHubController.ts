/**
 * App\Http\Controllers\DockerHubController: deploying from the workspace's Docker Hub
 * account. Its repositories and tags for the deploy dialog, deploying a tag's image as an
 * app, and that app's updates and redeploys on push.
 */
import { Gate } from '@/server/auth/gate';
import { config } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { DockerHubApp } from '@/server/models/DockerHubApp';
import { Integration } from '@/server/models/Integration';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit, NotAudited } from '@/server/support/Audit/AuditCoverage';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { ImageDeploy } from '@/server/support/Deploys/ImageDeploy';
import { ImageReference } from '@/server/support/Images/ImageReference';
import { RegistryClient } from '@/server/support/Images/RegistryClient';
import { DockerHubApps } from '@/server/support/Integrations/DockerHub/DockerHubApps';
import { DockerHubRepositories } from '@/server/support/Integrations/DockerHub/DockerHubRepositories';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { filled } from '@/server/support/Integrations/php';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abort, abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    repositories: NotAudited('Only reads'),
    tags: NotAudited('Only reads'),
    deploy: Audited,
    settings: Audited,
    update: Audited,
    useForPulls: Audited,
};

function toBool(value: unknown): boolean {
    return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}

/** The account's repositories, to pick one to deploy. */
export const repositories: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const account = await DockerHubRepositories.account(workspace);
    if (account === null) return json({ connected: false, account: null, repositories: [], error: null });
    const list =
        account.status === Integration.FAILING
            ? { repositories: [], error: account.last_error ?? __('Docker Hub turned the token down.') }
            : await DockerHubRepositories.make().list(account);

    return json({
        connected: true,
        account: { id: account.id, label: account.label, username: account.credential('username') },
        repositories: list.repositories,
        error: list.error,
    });
};

export const tags: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({ repository: ['required', 'string', 'max:255', 'regex:' + DockerHubRepositories.REPOSITORY_PATTERN] });
    const repository = String(data.repository).toLowerCase();
    const account = await DockerHubRepositories.account(workspace);
    abortIf(account === null || !DockerHubRepositories.owns(account, repository), 404);

    try {
        return json({ tags: await DockerHubRepositories.make().tags(account!, repository) });
    } catch (e) {
        if (e instanceof IntegrationFailed) return json({ tags: [], error: e.message });
        throw e;
    }
};

/** Deploys a tag of one of the account's repositories as an app. */
export const deploy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const account = (await DockerHubRepositories.account(workspace)) ?? abort(404);
    const queue = DaemonJobQueue.make();
    const user = req.user<User>()!;

    const reason = await queue.unavailable(machine, 'deploy');
    if (reason !== null) return json({ error: reason }, config('daemon.commands_enabled') ? 409 : 503);
    const raw = req.input('domain');
    if (typeof raw === 'string') req.merge({ domain: DeployRequest.bareDomain(raw) });
    const data = await req.validate(
        {
            repository: ['required', 'string', 'max:255', 'regex:' + DockerHubRepositories.REPOSITORY_PATTERN],
            tag: ['required', 'string', 'regex:' + DockerHubRepositories.TAG_PATTERN],
            service: ['required', 'string', 'max:63', `regex:${DeployRequest.SERVICE_PATTERN}`],
            port: ['required', 'integer', 'between:1,65535'],
            health_path: ['nullable', 'string', 'max:200', 'regex:/^\\/[\\x21-\\x7e]*$/'],
            domain: ['nullable', 'string', 'max:253', `regex:${DeployRequest.DOMAIN_PATTERN}`],
            wildcard: ['sometimes', 'boolean'],
            proxy: ['nullable', 'string', Rule.in(Object.keys(Machine.PROXIES))],
            https: ['sometimes', 'nullable', 'boolean'],
            extra_env: ['nullable', 'string', 'max:10000'],
        },
        { 'repository.regex': __('Pick a repository from the list.') },
    );
    const repository = String(data.repository).toLowerCase();
    if (!DockerHubRepositories.owns(account, repository)) {
        throw ValidationException.withMessages({ repository: __('That repository isn’t in this Docker Hub account or its organizations.') });
    }

    const domain = (data.domain ?? null) as string | null;
    DeployRequest.assertWildcard(machine, domain, toBool(data.wildcard ?? false));
    await DeployRequest.assertDocker(machine, user);
    const proxy = DeployRequest.proxy(machine, domain, (data.proxy ?? null) as string | null);
    const https = DeployRequest.https(machine, domain, data.https ?? null);
    const env = ImageDeploy.env((data.extra_env ?? null) as string | null);

    const image = ImageReference.parse(repository + ':' + String(data.tag));
    if (image === null) throw ValidationException.withMessages({ tag: __('That isn’t a tag name.') });
    const login = await DockerHubApps.login(machine, image);
    if (login !== null && !DaemonJobQueue.canUseRegistryLogins(machine)) {
        throw ValidationException.withMessages({
            form: __(':machine’s daemon is too old to pull private images. It updates itself, or run “sudo serverosd update” on the server, then deploy again.', { machine: machine.name }),
        });
    }
    let digest: string;
    try {
        digest = await RegistryClient.make().digest(image, login, true);
    } catch (e) {
        if (e instanceof RuntimeException) throw ValidationException.withMessages({ tag: e.message });
        throw e;
    }

    const job = DeployRequest.withHttps(DeployRequest.withProxy(ImageDeploy.job(data, image, digest, env), proxy), https);
    let record;
    try {
        record = await queue.deploy(machine, user, job);
    } catch (e) {
        if (e instanceof RuntimeException) return json({ error: e.message }, 503);
        throw e;
    }
    await DockerHubApps.remember(machine, String(data.service), image, digest, account);

    return json(
        {
            jobId: record.id,
            state: 'queued',
            template: image.display(),
            generated: [],
            kept: [],
            url: filled(domain) ? ((https ?? true) ? 'https://' : 'http://') + domain : null,
            localUrl: null,
            tunnel: null,
            port: Math.trunc(Number(data.port)),
            notes: null,
            commit: ImageDeploy.commitOf(digest),
        },
        202,
    );
};

/** Turns redeploying when a new image is pushed on or off, or makes a new webhook address. */
export const settings: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = String(req.routeParameter<string>('service'));
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        redeploy_on_push: ['required', 'boolean'],
        new_address: ['sometimes', 'boolean'],
    });

    abortIf((await ImageDeploy.live(machine, service)) === null, 404, 'This app wasn’t deployed from an image.');
    const apps = DockerHubApps.make();
    const was = Boolean(await DockerHubApp.query().where('machine_id', machine.id).where('service', service).value('redeploy_on_push'));
    const newAddress = toBool(data.new_address ?? false);
    const row = await apps.setPush(machine, service, req.user<User>()!, toBool(data.redeploy_on_push), newAddress);
    if (was === row.redeploy_on_push && !newAddress) AuditContext.nothingChanged();

    return json({ dockerHub: await apps.props(machine, service, true) });
};

/** Redeploys the app with the newest image of its tag. */
export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = String(req.routeParameter<string>('service'));
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    let job;
    try {
        job = await DockerHubApps.make().update(machine, service, req.user<User>()!);
    } catch (e) {
        if (e instanceof RuntimeException) {
            AuditContext.nothingChanged();

            return json({ error: e.message }, 409);
        }
        throw e;
    }

    return json({ jobId: job.id, state: 'queued' }, 202);
};

/** Uses the connected account's login for Docker Hub pulls, in place of the one saved in Settings. */
export const useForPulls: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id && integration.integrationProvider().key() === DockerHubRepositories.PROVIDER, 404);
    await Gate.authorize('manageMachines', workspace);
    const hub = DockerHubRepositories.make();
    if ((await hub.loginState(integration)).state === 'linked') {
        AuditContext.nothingChanged();

        return back();
    }

    await hub.syncLogin(integration, true);
    Inertia.flash('toast', { type: 'success', message: __('Deploys now pull from Docker Hub as :name.', { name: integration.credential('username') }) });

    return back();
};
