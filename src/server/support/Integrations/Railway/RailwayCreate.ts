/**
 * Using Railway like a cloud provider: make a service from an image, a GitHub repository or
 * a database template, in a project the token sees or a new one, and import it into Services
 * (create()); give an imported service a domain of Railway's own (domain()); delete one at
 * Railway (delete()). The account page offers what create() takes (optionsFrom()).
 *
 * Mutations go through RailwayClient.mutate(), which never sends one twice. When a later step
 * fails, what Railway made already stays there (nothing is deleted to undo it) and the error
 * says what was made.
 *
 * A database comes from Railway's template deploy, which makes its services in a workflow, so
 * they show up after the answer. The services already in the environment are read first, and
 * ImportRailwayTemplate reads the environment again a minute later and imports the new ones
 * named as the template names them (not one a teammate made meanwhile), trying again a few
 * times while they're still coming.
 *
 * Railway's docs don't say whether serviceDelete with an environment keeps the service's other
 * environments, so delete() only deletes a service it can see in no other environment.
 *
 *   await RailwayCreate.make().create(integration, workspace, user, { project: { id: 'prj-1' }, environmentId: 'env-1', name: 'web', source: { kind: 'image', image: 'nginx:1.27' } });
 *   await RailwayCreate.make().domain(row);   // 'web-production-1a2b.up.railway.app'
 *   await RailwayCreate.make().delete(row);
 */
import { ImportRailwayTemplate } from '@/server/jobs/ImportRailwayTemplate';
import { RefreshRailwayService } from '@/server/jobs/RefreshRailwayService';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ExternalServices } from '@/server/support/ExternalServices/ExternalServices';
import { isRow, type Row, row as asRow, rows } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { RailwayActions } from './RailwayActions';
import { RailwayClient } from './RailwayClient';
import { RailwayImport } from './RailwayImport';
import { type Inventory, type InventoryEnvironment, type InventoryProject, RailwayInventory } from './RailwayInventory';
import { RailwayProjectCreate, RailwayServiceCreate, RailwayServiceDelete, RailwayServiceDomainCreate, RailwayTemplate, RailwayTemplateDeploy } from './RailwayQueries';
import { RailwayToken } from './RailwayToken';

export type RailwaySource = { kind: 'image'; image: string } | { kind: 'repo'; repo: string; branch: string | null } | { kind: 'template'; code: string };

export interface RailwayNewService {
    /** A project the token sees, or a new one in one of its workspaces (the only one when `workspaceId` is null). */
    project: { id: string } | { new: string; workspaceId: string | null };
    /** Required for a project the token sees; a new project uses its first environment. */
    environmentId: string | null;
    name: string;
    source: RailwaySource;
}

export interface RailwayCreateOptions {
    workspaces: { id: string; name: string }[];
    /** Only the environments the token can open, pull request environments last. */
    projects: { id: string; name: string; workspaceId: string; environments: { id: string; name: string }[] }[];
    templates: { code: string; name: string }[];
}

export interface RailwayMade {
    name: string;
    project: { id: string; name: string; made: boolean };
    environment: { id: string; name: string };
    /** The imported service, for an image or a repository, or null when it couldn't be imported (importError says why). */
    service: ExternalService | null;
    /** A database: its services are imported when they show up. */
    waiting: boolean;
    importError: string | null;
}

/** What ImportRailwayTemplate keeps: where the template went and what was there before it. */
export interface RailwayTemplateWatch {
    integrationId: number;
    userId: number | null;
    projectId: string;
    environmentId: string;
    before: string[];
    /** How many services the template makes. */
    expected: number;
    /** The names the template gives its services, as deployed: only new services with these are imported. */
    names: string[];
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]*$/;

/** Railway's own domains, as serviceDomainCreate gives them. */
const RAILWAY_DOMAIN = /\.up\.railway\.app$/i;

export class RailwayCreate {
    static readonly KEY = 'App\\Support\\Integrations\\Railway\\RailwayCreate';

    /** The databases offered, by Railway's template code. */
    static readonly TEMPLATES: readonly { code: string; name: string }[] = [
        { code: 'postgres', name: 'PostgreSQL' },
        { code: 'redis', name: 'Redis' },
        { code: 'mysql', name: 'MySQL' },
        { code: 'mongo', name: 'MongoDB' },
    ];

    /** What a service or project name takes: letters, numbers, spaces, dashes and underscores. */
    static readonly NAME = NAME;

    static readonly NAME_LENGTH = 60;

    /** Seconds before a template's services are looked for, and between tries. */
    static readonly TEMPLATE_AFTER = 60;

    /** How many times they're looked for. */
    static readonly TEMPLATE_TRIES = 5;

    /** Seconds before a service made is read again (RefreshRailwayService), so its first deploy shows. */
    static readonly SYNC_AFTER = 60;

    static make(): RailwayCreate {
        return app.bound(RailwayCreate.KEY) ? app.make<RailwayCreate>(RailwayCreate.KEY) : new RailwayCreate();
    }

    static isTemplate(code: string): boolean {
        return RailwayCreate.TEMPLATES.some((template) => template.code === code);
    }

    /** The workspaces, projects and environments a service can be made in, and the databases. */
    static optionsFrom(inventory: Inventory): RailwayCreateOptions {
        return {
            workspaces: inventory.workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name })),
            projects: inventory.projects
                .map((project) => ({
                    id: project.id,
                    name: project.name,
                    workspaceId: project.workspace.id,
                    environments: [...project.environments.filter((environment) => environment.canAccess && !environment.ephemeral), ...project.environments.filter((environment) => environment.canAccess && environment.ephemeral)].map(
                        (environment) => ({ id: environment.id, name: environment.name }),
                    ),
                }))
                .filter((project) => project.environments.length > 0),
            templates: RailwayCreate.TEMPLATES.map((template) => ({ ...template })),
        };
    }

    /** optionsFrom() the account's inventory, kept two minutes. @throws IntegrationFailed */
    async options(integration: Integration): Promise<RailwayCreateOptions> {
        return RailwayCreate.optionsFrom(await RailwayInventory.make().list(integration));
    }

    /**
     * Makes the service at Railway: the project first when it's new, then the service (Railway
     * deploys it), then imports it. A database is deployed from its template and imported by
     * ImportRailwayTemplate when its services show up. Where it goes is checked against the
     * inventory first (read again once when it isn't there), so a refusal makes nothing.
     *
     * @throws ValidationException
     * @throws IntegrationFailed
     */
    async create(integration: Integration, workspace: Workspace, user: User | null, input: RailwayNewService): Promise<RailwayMade> {
        if (integration.status === Integration.FAILING) {
            throw ValidationException.withMessages({ railway: __(':provider stopped taking this token. Connect it again first.', { provider: 'Railway' }) });
        }
        const client = new RailwayClient(integration.credential('token'));
        const inventories = RailwayInventory.make();
        let inventory = await inventories.list(integration);
        let place = where(inventory, input);
        if (place.missing) {
            inventory = await inventories.list(integration, true);
            place = where(inventory, input);
        }
        if (Object.keys(place.errors).length > 0) throw ValidationException.withMessages(place.errors);

        const name = input.name.trim();
        const source = input.source;
        // Read before anything is made, so a template Railway doesn't have makes nothing.
        const template = source.kind === 'template' ? await this.template(client, source.code) : null;

        let project: RailwayMade['project'];
        let environment: RailwayMade['environment'];
        if (place.project !== null && place.environment !== null) {
            project = { id: place.project.id, name: place.project.name, made: false };
            environment = { id: place.environment.id, name: place.environment.name };
        } else {
            const made = asRow((await mutate(integration, client, RailwayProjectCreate, { input: { name: place.newName, workspaceId: place.workspaceId } })).projectCreate);
            const environments = rows(asRow(made.environments).edges).flatMap((edge) => (isRow(edge.node) ? [edge.node] : []));
            const base = environments.find((node) => node.id === made.baseEnvironmentId) ?? environments[0] ?? null;
            project = { id: text(made.id), name: text(made.name) || place.newName, made: true };
            environment = { id: base === null ? text(made.baseEnvironmentId) : text(base.id), name: base === null ? '' : text(base.name) };
        }

        // After a new project, a failure says it's there, and the account page lists it.
        const afterProject = async <T>(work: () => Promise<T>): Promise<T> => {
            try {
                return await work();
            } catch (e) {
                if (!(e instanceof IntegrationFailed) || !project.made) throw e;
                await inventories.forget(integration);
                throw new IntegrationFailed(
                    e.message + ' ' + __('ServerOS made the project :project at Railway first, and it’s still there.', { project: project.name }),
                    e.reason,
                    e.status,
                );
            }
        };

        if (template !== null) {
            await afterProject(async () => {
                const before = project.made ? [] : await this.servicesIn(integration, place.project!, environment.id);
                const config = named(template.config, name);
                await mutate(integration, client, RailwayTemplateDeploy, {
                    input: { templateId: template.id, serializedConfig: config, projectId: project.id, environmentId: environment.id },
                });
                const names = Object.values(asRow(config.services)).flatMap((service) => (isRow(service) && text(service.name) !== '' ? [text(service.name)] : []));
                await ImportRailwayTemplate.dispatch(integration.id, user?.id ?? null, project.id, environment.id, before, Math.max(1, Object.keys(asRow(config.services)).length), names).delay(
                    now().addSeconds(RailwayCreate.TEMPLATE_AFTER),
                );
            });
            await inventories.forget(integration);

            return { name, project, environment, service: null, waiting: true, importError: null };
        }

        // An image or a repository. Without a branch Railway takes the repository's default.
        const asked: Row = { projectId: project.id, environmentId: environment.id, name };
        if (source.kind === 'image') asked.source = { image: source.image };
        if (source.kind === 'repo') {
            asked.source = { repo: source.repo };
            if (source.branch !== null && source.branch !== '') asked.branch = source.branch;
        }
        const made = await afterProject(async () => {
            try {
                return asRow((await mutate(integration, client, RailwayServiceCreate, { input: asked })).serviceCreate);
            } catch (e) {
                if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND && source.kind === 'repo') {
                    throw new IntegrationFailed(__('Railway can’t see :repo. Check the name, and that Railway’s GitHub app has access to it.', { repo: source.repo }), e.reason, e.status);
                }
                throw e;
            }
        });
        const serviceId = text(made.id);

        let service: ExternalService | null = null;
        let importError: string | null = null;
        try {
            await inventories.forget(integration);
            // Only this project is read for the import, not every project the token sees.
            const where = { id: project.id, name: project.name, workspace: place.project?.workspace ?? { id: place.workspaceId ?? '', name: '' } };
            const read = (await inventories.detail(integration, where, [environment.id])) ?? { ...where, url: RailwayInventory.projectUrl(project.id), environments: [], more: false };
            service = (await RailwayImport.make().import(integration, workspace, [{ environmentId: environment.id, serviceId }], user, read))[0] ?? null;
        } catch (e) {
            if (e instanceof IntegrationFailed) importError = e.message;
            else if (e instanceof ValidationException) importError = Object.values(e.errors).flat()[0] ?? '';
            else throw e;
        }
        const row = service === null ? null : await service.related<RailwayService | null>('railway');
        if (row !== null) {
            await deploying(row);
            await RefreshRailwayService.dispatch(row.id).delay(now().addSeconds(RailwayCreate.SYNC_AFTER));
        }

        return { name, project, environment, service, waiting: false, importError };
    }

    /**
     * Imports the services a template made: the ones in the environment that weren't there
     * before it was deployed and are named as the template names them, so a service a
     * teammate made meanwhile stays out. `waiting` is true while fewer than it makes have
     * shown up.
     *
     * @throws IntegrationFailed
     * @throws ValidationException
     */
    async watchTemplate(integration: Integration, watch: RailwayTemplateWatch): Promise<{ imported: ExternalService[]; waiting: boolean }> {
        const project = await RailwayInventory.make().detail(integration, { id: watch.projectId, name: '', workspace: { id: '', name: '' } }, [watch.environmentId]);
        const environment = project?.environments.find((candidate) => candidate.id === watch.environmentId && candidate.canAccess) ?? null;
        if (environment === null) return { imported: [], waiting: false };

        const before = new Set(watch.before);
        const names = new Set(watch.names.map((name) => name.trim().toLowerCase()));
        const appeared = environment.services.filter((service) => !before.has(service.serviceId) && (names.size === 0 || names.has(service.name.trim().toLowerCase())));
        if (appeared.length === 0) return { imported: [], waiting: true };

        const workspace = await integration.related<Workspace>('workspace');
        const user = watch.userId === null ? null : await User.query().find(watch.userId);
        const imported = await RailwayImport.make().import(
            integration,
            workspace,
            appeared.map((service) => ({ environmentId: environment.id, serviceId: service.serviceId })),
            user,
        );
        for (const service of imported) {
            const row = await service.related<RailwayService | null>('railway');
            if (row !== null) await deploying(row);
        }
        if (imported.length > 0) {
            await Activity.record(workspace, 'integration.railway_import', integration.label, null, user, {
                provider: 'Railway',
                count: imported.length,
                names: RailwayImport.names(imported),
            });
        }

        return { imported, waiting: appeared.length < watch.expected };
    }

    /**
     * Gives the service a domain of Railway's own in its environment, keeps it in the row's
     * details, and points the service's address at it when that was Railway's dashboard.
     * Returns the domain.
     *
     * @throws ValidationException
     * @throws IntegrationFailed
     */
    async domain(row: RailwayService): Promise<string> {
        const integration = await RailwayActions.integrationOf(row);
        const name = await nameOf(row);
        const details = (await RailwayService.query().find(row.id))?.details ?? row.details ?? {};
        const domains = Array.isArray(details.domains) ? details.domains.filter((domain): domain is string => typeof domain === 'string' && domain !== '') : [];
        const had = domains.find((domain) => RAILWAY_DOMAIN.test(domain));
        if (had !== undefined) {
            throw ValidationException.withMessages({ railway: __(':name has a Railway domain already: :domain.', { name, domain: had }) });
        }

        const data = await mutate(integration, new RailwayClient(integration.credential('token')), RailwayServiceDomainCreate, {
            input: { serviceId: row.service_id, environmentId: row.environment_id },
        });
        const domain = text(asRow(data.serviceDomainCreate).domain);
        if (domain === '') throw new IntegrationFailed(__(':provider turned the request down.', { provider: 'Railway' }), IntegrationFailed.INVALID);

        await RailwayActions.mergeDetails(row, { domains: [...domains, domain] });
        const service = await row.related<ExternalService | null>('externalService');
        const dashboard = typeof details.dashboard === 'string' ? details.dashboard : RailwayInventory.serviceUrl(row.project_id, row.service_id, row.environment_id);
        if (service !== null && (service.url === null || service.url === undefined || service.url === '' || service.url === dashboard)) {
            await service.forceFill({ url: 'https://' + domain }).save();
        }
        await RailwayInventory.make().forget(integration);
        await RailwayActions.refreshSoon(row);

        return domain;
    }

    /**
     * Deletes the service at Railway, then removes it from Services with its links. Railway's
     * docs don't promise that serviceDelete keeps the service's other environments, so its
     * project is read fresh first, and a service that also runs in another environment, or in a
     * project with an environment the token can't see, is refused and nothing changes: that's
     * deleted in Railway, where the environment is picked. A service Railway doesn't have any
     * more is removed from Services. Only a workspace admin's token may delete at Railway.
     *
     * @throws ValidationException
     * @throws IntegrationFailed
     */
    async delete(row: RailwayService): Promise<void> {
        const integration = await RailwayActions.integrationOf(row);
        const name = await nameOf(row);
        const inventories = RailwayInventory.make();
        const where = { id: row.project_id, name: row.project_name, workspace: { id: row.railway_workspace_id ?? '', name: '' } };
        const read = await inventories.readProject(integration, where, [row.environment_id]);
        const project = read.project;
        const own = project?.environments.find((environment) => environment.id === row.environment_id);
        const refuse = (message: string): never => {
            throw ValidationException.withMessages({ railway: message });
        };

        if (own !== undefined && !own.canAccess) {
            throw await RailwayToken.refusal(
                integration,
                new IntegrationFailed('', IntegrationFailed.PERMISSION),
                __('Railway says this token can’t reach that. Use an account token, or a workspace token that can see it.'),
            );
        }
        if (project !== null) {
            if (!read.whole || project.more || project.environments.some((environment) => !environment.canAccess)) {
                refuse(__('This token can’t see every environment of :project, so :name may run in one it can’t see. Delete it in Railway, where you pick the environment.', { project: project.name || row.project_name, name }));
            }
            const elsewhere = project.environments.filter((environment) => environment.id !== row.environment_id && environment.services.some((service) => service.serviceId === row.service_id));
            if (elsewhere.length > 0) {
                refuse(__(':name also runs in :environments. Delete it in Railway, where you pick the environment.', { name, environments: elsewhere.map((environment) => environment.name).join(', ') }));
            }
        }

        const here = own?.services.some((service) => service.serviceId === row.service_id) ?? false;
        if (here) {
            try {
                await new RailwayClient(integration.credential('token')).mutate(RailwayServiceDelete, { id: row.service_id, environmentId: row.environment_id });
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                if (e.reason === IntegrationFailed.PERMISSION) {
                    const token = await RailwayToken.turnedDown(integration);
                    if (token !== null) throw token;
                    if (!(await this.gone(integration, row))) {
                        throw new IntegrationFailed(__('Railway didn’t let this token delete :name. Only admins of the Railway workspace can delete services; members can’t.', { name }), IntegrationFailed.PERMISSION, e.status);
                    }
                } else if (e.reason !== IntegrationFailed.NOT_FOUND) throw e;
            }
        }

        await RailwayActions.make().forget(row);
        await inventories.forget(integration);
        const service = await row.related<ExternalService | null>('externalService');
        if (service !== null) await ExternalServices.remove(service);
    }

    /**
     * After serviceDelete answered "Not Authorized" to a token Railway still takes: whether
     * Railway deleted the service already (it may answer that for one it doesn't have), read
     * from its environment again.
     */
    private async gone(integration: Integration, row: RailwayService): Promise<boolean> {
        let project: InventoryProject | null;
        try {
            project = await RailwayInventory.make().detail(integration, { id: row.project_id, name: row.project_name, workspace: { id: '', name: '' } }, [row.environment_id]);
        } catch (e) {
            if (e instanceof IntegrationFailed) return false;
            throw e;
        }
        const environment = project?.environments.find((candidate) => candidate.id === row.environment_id);
        if (project !== null && (environment === undefined || !environment.canAccess)) return false;

        return !(environment?.services.some((service) => service.serviceId === row.service_id) ?? false);
    }

    /** A template by its code, with the config to deploy it. @throws IntegrationFailed */
    private async template(client: RailwayClient, code: string): Promise<{ id: string; name: string; config: Row }> {
        const template = asRow((await client.query(RailwayTemplate, { code })).template);
        const config = template.serializedConfig;
        if (text(template.id) === '' || !isRow(config)) {
            throw ValidationException.withMessages({ template: __('Railway doesn’t have that database template right now. Pick another.') });
        }

        return { id: text(template.id), name: text(template.name), config };
    }

    /** The services in an environment now, read fresh. @throws IntegrationFailed */
    private async servicesIn(integration: Integration, project: InventoryProject, environmentId: string): Promise<string[]> {
        const read = await RailwayInventory.make().detail(integration, project, [environmentId]);

        return (read?.environments.find((environment) => environment.id === environmentId)?.services ?? []).map((service) => service.serviceId);
    }
}

interface Place {
    project: InventoryProject | null;
    environment: InventoryEnvironment | null;
    /** For a new project. */
    newName: string;
    workspaceId: string | null;
    errors: Record<string, string>;
    /** The project or environment isn't in the inventory, so it's worth reading again. */
    missing: boolean;
}

/** Where the service goes, from the inventory, with what's wrong with it. */
function where(inventory: Inventory, input: RailwayNewService): Place {
    const place: Place = { project: null, environment: null, newName: '', workspaceId: null, errors: {}, missing: false };
    if ('new' in input.project) {
        place.newName = input.project.new.trim();
        const asked = input.project.workspaceId;
        const workspace = asked === null ? (inventory.workspaces.length === 1 ? inventory.workspaces[0] : null) : (inventory.workspaces.find((candidate) => candidate.id === asked) ?? null);
        if (workspace === null) place.errors.workspace_id = __('Pick the Railway workspace to make the project in.');
        else place.workspaceId = workspace.id;

        return place;
    }

    const projectId = input.project.id;
    place.project = inventory.projects.find((project) => project.id === projectId) ?? null;
    if (place.project === null) {
        place.errors.project_id = __('Railway doesn’t list that project for this token. Refresh and pick again.');
        place.missing = true;

        return place;
    }
    place.environment = place.project.environments.find((environment) => environment.id === input.environmentId && environment.canAccess) ?? null;
    if (place.environment === null) {
        place.errors.environment_id = __('Pick an environment of that project.');
        place.missing = input.environmentId !== null;
    }

    return place;
}

/** The template's config with its one service named as asked. A template with several keeps their names. */
function named(config: Row, name: string): Row {
    const copy = structuredClone(config);
    const services = asRow(copy.services);
    const keys = Object.keys(services);
    const only = keys.length === 1 ? services[keys[0]] : null;
    if (isRow(only)) services[keys[0]] = { ...only, name };

    return copy;
}

/** A service made a moment ago has no deployment yet, but one is on its way. */
async function deploying(row: RailwayService): Promise<void> {
    if ((row.details?.status ?? 'unknown') === 'unknown') await RailwayActions.mergeDetails(row, { status: 'pending' });
}

/**
 * A mutation. Railway's "Not Authorized" there is the token's role, unless the token itself
 * was turned down (RailwayToken: the account is failing then, and its words say so).
 */
async function mutate(integration: Integration, client: RailwayClient, document: string, variables: Row): Promise<Row> {
    try {
        return await client.mutate(document, variables);
    } catch (e) {
        if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.PERMISSION) {
            throw await RailwayToken.refusal(integration, e, __('Railway didn’t let this token do that. Its role in the Railway workspace may not allow it.'));
        }
        throw e;
    }
}

async function nameOf(row: RailwayService): Promise<string> {
    return (await row.related<ExternalService | null>('externalService'))?.name ?? row.service_name;
}

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}
