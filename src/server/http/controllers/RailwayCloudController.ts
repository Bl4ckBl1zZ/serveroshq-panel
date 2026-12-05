/**
 * Using Railway like a cloud provider (RailwayCreate): make a service from an account's page,
 * give an imported service a Railway domain, and delete one at Railway. New in the port, not
 * from the Laravel app.
 *
 *   store    POST    {workspace}/integrations/{integration}/railway/services      workspace.integrations.railway.services.store   #[Audited]
 *   domain   POST    {workspace}/external-services/{externalService}/railway/domain  workspace.external-services.railway.domain    #[Audited]
 *   destroy  DELETE  {workspace}/external-services/{externalService}/railway        workspace.external-services.railway.destroy   #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import type { RailwayService } from '@/server/models/RailwayService';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Capability } from '@/server/support/Integrations/Capability';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { RailwayCreate, type RailwayNewService, type RailwaySource } from '@/server/support/Integrations/Railway/RailwayCreate';
import { Inertia } from '../inertia';
import type { Request } from '../Request';
import { back, toRoute } from '../redirect';
import { abortIf, abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, domain: Audited, destroy: Audited };

const NAME_RULE = `regex:/${RailwayCreate.NAME.source}/`;

/** An image reference: registry and path in lower case, then a tag and a digest when given. */
const IMAGE = /^[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?::[0-9]{1,5})?(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/;

/** A GitHub repository as owner/name. */
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

/** What Git takes in a branch name, roughly: no spaces or ~ ^ : ? * [ \. */
const BRANCH = /^[^\s~^:?*[\\]+$/;

/** Railway's failure as an error under `railway`. */
async function call<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ railway: e.message });
    }
}

/** The workspace, the external service and its Railway row; 404 for another workspace's service or one not imported from Railway. */
async function railwayOf(req: Request): Promise<[Workspace, ExternalService, RailwayService]> {
    const workspace = req.routeParameter<Workspace>('workspace');
    const service = req.routeParameter<ExternalService>('externalService');
    abortUnless(service.workspace_id === workspace.id, 404);
    const row = await service.related<RailwayService | null>('railway');
    abortIf(row === null, 404);

    return [workspace, service, row!];
}

const given = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id && integration.provider === 'railway', 404);
    const provider = integration.integrationProvider();
    abortUnless(provider.can(Capability.CreateServices), 404);
    await Gate.authorize(provider.ability(), workspace);
    if (integration.status === Integration.FAILING) {
        throw ValidationException.withMessages({ railway: __(':provider stopped taking this token. Connect it again first.', { provider: provider.name() }) });
    }

    const nameWords = __('Use letters, numbers, spaces, dashes and underscores, like web or api-worker.');
    const data = await req.validate(
        {
            project_id: ['nullable', 'required_without:new_project', 'string', 'max:64'],
            new_project: ['nullable', 'string', `max:${RailwayCreate.NAME_LENGTH}`, NAME_RULE],
            workspace_id: ['nullable', 'string', 'max:64'],
            environment_id: ['nullable', 'required_with:project_id', 'string', 'max:64'],
            name: ['required', 'string', `max:${RailwayCreate.NAME_LENGTH}`, NAME_RULE],
            source: ['required', 'string', 'in:image,repo,template'],
            image: ['nullable', 'required_if:source,image', 'string', 'max:255', `regex:/${IMAGE.source}/`],
            repo: ['nullable', 'required_if:source,repo', 'string', 'max:140', `regex:/${REPO.source}/`],
            branch: ['nullable', 'string', 'max:255', `regex:/${BRANCH.source}/`],
            template: ['nullable', 'required_if:source,template', 'string', 'in:' + RailwayCreate.TEMPLATES.map((template) => template.code).join(',')],
        },
        {
            'project_id.required_without': __('Pick a project, or name a new one.'),
            'environment_id.required_with': __('Pick an environment.'),
            'name.regex': nameWords,
            'new_project.regex': nameWords,
            'image.required_if': __('Type the image to run, like nginx:1.27.'),
            'image.regex': __('Use an image like nginx:1.27 or ghcr.io/owner/app:tag.'),
            'repo.required_if': __('Type the repository, like acme/shop.'),
            'repo.regex': __('Use the repository’s owner and name, like acme/shop.'),
            'branch.regex': __('Use a branch name, like main.'),
            'template.required_if': __('Pick a database from the list.'),
            'template.in': __('Pick a database from the list.'),
        },
        { name: __('name'), new_project: __('project name') },
    );

    const projectId = given(data.project_id);
    const kind = String(data.source);
    const source: RailwaySource =
        kind === 'image'
            ? { kind: 'image', image: String(data.image).trim() }
            : kind === 'repo'
              ? { kind: 'repo', repo: String(data.repo).trim(), branch: given(data.branch) }
              : { kind: 'template', code: String(data.template) };
    const input: RailwayNewService = {
        project: projectId !== null ? { id: projectId } : { new: given(data.new_project) ?? '', workspaceId: given(data.workspace_id) },
        environmentId: given(data.environment_id),
        name: String(data.name).trim(),
        source,
    };
    const user = req.user<User>()!;

    const made = await call(() => RailwayCreate.make().create(integration, workspace, user, input));

    const from = source.kind === 'image' ? source.image : source.kind === 'repo' ? source.repo : (RailwayCreate.TEMPLATES.find((template) => template.code === source.code)?.name ?? source.code);
    await Activity.record(workspace, 'integration.railway_create', made.name, null, user, {
        provider: provider.name(),
        account: integration.label,
        project: made.project.name,
        environment: made.environment.name,
        source: source.kind,
        from,
        ...(made.project.made ? { new_project: true } : {}),
    });

    if (made.waiting) {
        Inertia.flash('toast', { type: 'success', message: __('Railway is making :name. It’s imported into Services when it shows up, in a minute or so.', { name: made.name }) });
    } else if (made.service === null) {
        Inertia.flash('toast', { type: 'warning', message: __('Made :name at Railway, but ServerOS couldn’t import it yet. Import it from the list in a minute.', { name: made.name }) });
    } else {
        Inertia.flash('toast', { type: 'success', message: __('Made :name at Railway and imported it. Railway is deploying it now.', { name: made.name }) });
    }

    return back();
};

export const domain: Handler = async (req) => {
    const [workspace, service, row] = await railwayOf(req);
    await Gate.authorize('manageMachines', workspace);

    const added = await call(() => RailwayCreate.make().domain(row));
    await Activity.record(workspace, 'external_service.railway_domain', service.name, null, req.user<User>(), { domain: added });
    Inertia.flash('toast', { type: 'success', message: __('Added :domain to :name.', { domain: added, name: service.name }) });

    return back();
};

export const destroy: Handler = async (req) => {
    const [workspace, service, row] = await railwayOf(req);
    await Gate.authorize('manageMachines', workspace);
    if (req.string('confirm').trim() !== service.name) {
        throw ValidationException.withMessages({ confirm: __('Type :name to delete it.', { name: service.name }) });
    }
    const name = service.name;
    const meta = { project: row.project_name, environment: row.environment_name };

    await call(() => RailwayCreate.make().delete(row));
    await Activity.record(workspace, 'external_service.railway_delete', name, null, req.user<User>(), meta);
    Inertia.flash('toast', { type: 'success', message: __('Deleted :name at Railway.', { name }) });

    return toRoute('workspace.services.index', { workspace: workspace.slug });
};
