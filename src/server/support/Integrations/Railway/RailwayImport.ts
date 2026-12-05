/**
 * Importing Railway services from an account's page. Each picked service, in one environment
 * of one project, becomes an external service (so it shows on the Services page with the
 * rest) and a railway_services row that keeps Railway's ids and what Railway last said.
 *
 * Every pick is checked against the account's inventory first (read again once when one
 * isn't in the cached copy), or against one project read just now when the caller has it,
 * and then they're all made in one transaction, so a refused pick leaves nothing half done.
 * A pick that's imported already is skipped, one another Railway account of the workspace
 * imported (an account token and a workspace token see the same services) is refused, and
 * one that was imported before the account was disconnected (its external service kept,
 * with the same `resource`) is linked again instead of made twice.
 *
 * Names are compared without case or accents (MySQL's collation treats Café and cafe as one),
 * and a name taken by an import running at the same moment is refused with words to try again.
 *
 *   await RailwayImport.make().import(integration, workspace, [{ environmentId, serviceId }], user);
 *   await RailwayImport.make().imported(integration);   // { 'env-1:svc-1': { externalServiceId: 4, href } }
 *   RailwayImport.kindOf('redis:7', 'sessions');         // 'cache'
 */
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { __, transChoice } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { ExternalService } from '@/server/models/ExternalService';
import type { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { isUniqueViolation } from '@/server/support/Auth/GoogleTeamAccess';
import { ExternalServices } from '@/server/support/ExternalServices/ExternalServices';
import { mbSubstr } from '../php';
import { type Inventory, type InventoryEnvironment, type InventoryProject, type InventoryService, RailwayInventory } from './RailwayInventory';

export interface RailwayPick {
    environmentId: string;
    serviceId: string;
}

export interface ImportedService {
    externalServiceId: number;
    href: string;
}

interface Found {
    pick: RailwayPick;
    project: InventoryProject;
    environment: InventoryEnvironment;
    service: InventoryService;
}

/** What external_services.name holds. */
const NAME_LENGTH = 80;

/** What railway_services keeps of a name. */
const LABEL_LENGTH = 255;

/** How many names an activity entry keeps. */
const NAMED = 5;

/** By what the image is, then the service's name. A name has to stand on its own: `redistribute` isn't Redis. */
const KINDS: [string, RegExp][] = [
    ['database', /(?<![a-z])(?:postgres(?:ql)?|postgis|timescale(?:db)?|mysql|mariadb|mongo(?:db)?|clickhouse|cockroach(?:db)?)(?![a-z])/i],
    ['cache', /(?<![a-z])(?:redis|valkey|keydb|dragonfly(?:db)?|memcached)(?![a-z])/i],
    ['queue', /(?<![a-z])(?:rabbitmq|nats|kafka|redpanda)(?![a-z])/i],
    ['storage', /(?<![a-z])minio(?![a-z])/i],
];

const length = (text: string): number => Array.from(text).length;

/** A name as the unique index compares it at its loosest (MySQL's accent- and case-insensitive collation). */
const folded = (name: string): string => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export class RailwayImport {
    static readonly KEY = 'App\\Support\\Integrations\\Railway\\RailwayImport';

    static make(): RailwayImport {
        return app.bound(RailwayImport.KEY) ? app.make<RailwayImport>(RailwayImport.KEY) : new RailwayImport();
    }

    /** How a service in an environment is keyed: in `imported()`, the account page and external_services.resource. */
    static key(environmentId: string, serviceId: string): string {
        return `${environmentId}:${serviceId}`;
    }

    /** What kind of external service it is: from its image when that says, else from its name, else an app. */
    static kindOf(image: string | null | undefined, name: string): string {
        for (const text of [image ?? '', name]) {
            const kind = KINDS.find(([, pattern]) => pattern.test(text));
            if (kind !== undefined) return kind[0];
        }

        return 'app';
    }

    /**
     * A name no other external service in the workspace has (`taken`, compared without case or
     * accents): the service's, then with its environment, then with its project and
     * environment, then numbered. At most 80 characters; only the service's part is cut.
     */
    static nameFor(service: string, environment: string, project: string, taken: ReadonlySet<string>): string {
        const loose = new Set([...taken].map(folded));
        const free = (name: string): boolean => !loose.has(folded(name));
        const name = service.trim();
        for (const label of ['', ` (${environment})`, ` (${project}, ${environment})`]) {
            const candidate = fit(name, label);
            if (free(candidate)) return candidate;
        }
        for (let n = 2; ; n++) {
            const candidate = fit(name, ` (${project}, ${environment})`, ` ${n}`);
            if (free(candidate)) return candidate;
        }
    }

    /** The first few names, for an activity entry. */
    static names(services: ExternalService[]): string {
        const names = services.slice(0, NAMED).map((service) => service.name);

        return services.length > NAMED ? [...names, '…'].join(', ') : names.join(', ');
    }

    /** The account's imported services, by `environmentId:serviceId`. */
    async imported(integration: Integration): Promise<Record<string, ImportedService>> {
        const workspace = await integration.related<Workspace>('workspace');
        const out: Record<string, ImportedService> = {};
        for (const row of await RailwayService.query().where('integration_id', integration.id).orderBy('id').get()) {
            out[RailwayImport.key(row.environment_id, row.service_id)] = {
                externalServiceId: row.external_service_id,
                href: workspace.url(`/external-services/${row.external_service_id}`),
            };
        }

        return out;
    }

    async count(integration: Integration): Promise<number> {
        return RailwayService.query().where('integration_id', integration.id).count();
    }

    /**
     * Imports the picks that aren't imported yet and returns their external services. Picks
     * Railway doesn't list for this token, or in an environment it can't open, or that another
     * Railway account of the workspace imported, are refused with a validation error naming
     * them, and nothing is imported. With `read` (one project read just now) the picks are
     * looked for there instead of in the account's inventory.
     *
     * @throws IntegrationFailed when Railway can't be read
     * @throws ValidationException
     */
    async import(integration: Integration, workspace: Workspace, picks: RailwayPick[], user: User | null, read: InventoryProject | null = null): Promise<ExternalService[]> {
        const unique = new Map(picks.map((pick) => [RailwayImport.key(pick.environmentId, pick.serviceId), pick]));
        const imported = new Set(Object.keys(await this.imported(integration)));
        const wanted = [...unique.entries()].filter(([key]) => !imported.has(key)).map(([, pick]) => pick);
        if (wanted.length === 0) return [];
        await this.refuseElsewhere(integration, workspace, wanted);

        let inventory: Inventory = { workspaces: [], projects: read === null ? [] : [read], more: false, fetchedAt: '' };
        let found = wanted.map((pick) => find(inventory, pick));
        if (read === null) {
            const inventories = RailwayInventory.make();
            inventory = await inventories.list(integration);
            found = wanted.map((pick) => find(inventory, pick));
            if (found.some((item) => item === null)) {
                inventory = await inventories.list(integration, true);
                found = wanted.map((pick) => find(inventory, pick));
            }
        }
        const missing = wanted.filter((_, i) => found[i] === null);
        if (missing.length > 0) throw refusal(inventory, missing);

        try {
            return await transaction(async () => {
                const taken = new Set((await ExternalService.query().where('workspace_id', workspace.id).pluck('name')) as string[]);
                const made: ExternalService[] = [];
                for (const item of found as Found[]) {
                    made.push(await this.importOne(integration, workspace, item, taken, user));
                }

                return made;
            });
        } catch (e) {
            // Another import took a name between reading the names and saving.
            if (isUniqueViolation(e)) throw ValidationException.withMessages({ services: __('Another import took one of those names just now, so nothing was imported. Try again.') });
            throw e;
        }
    }

    /** Refuses picks another Railway account of the workspace imported already. @throws ValidationException */
    private async refuseElsewhere(integration: Integration, workspace: Workspace, picks: RailwayPick[]): Promise<void> {
        const keys = new Set(picks.map((pick) => RailwayImport.key(pick.environmentId, pick.serviceId)));
        const others = (
            await RailwayService.query()
                .where('workspace_id', workspace.id)
                .where('integration_id', '!=', integration.id)
                .whereIn(
                    'service_id',
                    picks.map((pick) => pick.serviceId),
                )
                .with('integration', 'externalService')
                .orderBy('id')
                .get()
        ).filter((row) => keys.has(RailwayImport.key(row.environment_id, row.service_id)));
        if (others.length === 0) return;

        const messages = [__('Nothing was imported.')];
        for (const row of others) {
            messages.push(
                __(':name is imported already from :account.', {
                    name: row.getRelation<ExternalService | null>('externalService')?.name ?? row.service_name,
                    account: row.getRelation<Integration | null>('integration')?.label ?? 'Railway',
                }),
            );
        }
        throw ValidationException.withMessages({ services: messages.join(' ') });
    }

    /**
     * What disconnecting does with the imported services: with `remove`, deletes them (and
     * their links and icons); else they stay in Services, no longer tied to the account.
     * Returns what to tell the person, or null when nothing was imported.
     */
    async disconnect(integration: Integration, remove: boolean): Promise<string | null> {
        const rows = await RailwayService.query().where('integration_id', integration.id).get();
        if (rows.length === 0) return null;
        const services = await ExternalService.query()
            .where('workspace_id', integration.workspace_id)
            .whereIn(
                'id',
                rows.map((row) => row.external_service_id),
            )
            .orderBy('name')
            .get();

        if (!remove) {
            await ExternalService.query()
                .whereIn(
                    'id',
                    services.map((service) => service.id),
                )
                .update({ integration_id: null });
            await RailwayService.query().where('integration_id', integration.id).delete();

            return transChoice(
                'Disconnected :name. Its imported service stays in Services. Nothing changed at Railway.|Disconnected :name. Its :count imported services stay in Services. Nothing changed at Railway.',
                services.length,
                { name: integration.label, count: services.length },
            );
        }

        const workspace = await integration.related<Workspace>('workspace');
        for (const service of services) {
            await Activity.record(workspace, 'external_service.remove', service.name);
            await ExternalServices.remove(service);
        }

        return transChoice(
            'Disconnected :name and deleted :count imported service. Nothing changed at Railway.|Disconnected :name and deleted :count imported services. Nothing changed at Railway.',
            services.length,
            { name: integration.label, count: services.length },
        );
    }

    /** One pick's external service (made, or one kept from before linked again) and its railway_services row. */
    private async importOne(integration: Integration, workspace: Workspace, item: Found, taken: Set<string>, user: User | null): Promise<ExternalService> {
        const { project, environment, service } = item;
        const resource = RailwayImport.key(environment.id, service.serviceId);
        const kept = await ExternalService.query().where('workspace_id', workspace.id).whereNull('integration_id').where('resource', resource).whereDoesntHave('railway').orderBy('id').first();

        let external: ExternalService;
        if (kept !== null) {
            await kept.forceFill({ integration_id: integration.id }).save();
            external = kept;
        } else {
            const name = RailwayImport.nameFor(service.name, environment.name, project.name, taken);
            taken.add(name);
            external = await ExternalService.forceCreate({
                workspace_id: workspace.id,
                name,
                kind: RailwayImport.kindOf(service.source?.image, service.name),
                provider: 'Railway',
                logo: 'railway',
                url: service.domains.length > 0 ? 'https://' + service.domains[0] : service.url,
                integration_id: integration.id,
                resource,
                created_by: user?.id ?? null,
            });
        }

        await RailwayService.forceCreate({
            workspace_id: workspace.id,
            integration_id: integration.id,
            external_service_id: external.id,
            railway_workspace_id: project.workspace.id !== '' ? project.workspace.id : null,
            project_id: project.id,
            project_name: mbSubstr(project.name, 0, LABEL_LENGTH),
            environment_id: environment.id,
            environment_name: mbSubstr(environment.name, 0, LABEL_LENGTH),
            service_id: service.serviceId,
            service_name: mbSubstr(service.name, 0, LABEL_LENGTH),
            details: {
                status: service.status,
                deployment: service.deployment,
                running: service.running,
                source: service.source,
                domains: service.domains,
                region: service.region,
                replicas: service.replicas,
                dashboard: service.url,
            },
            synced_at: now(),
        });

        return external;
    }
}

/** `name` and the label, at most NAME_LENGTH characters, cut from the name. A label too long to keep whole is cut too, never the counter. */
function fit(name: string, label: string, counter = ''): string {
    const room = NAME_LENGTH - length(label + counter);
    if (room >= 1) return (length(name) <= room ? name : mbSubstr(name, 0, room).trimEnd()) + label + counter;

    return mbSubstr(name + label, 0, NAME_LENGTH - length(counter)).trimEnd() + counter;
}

/** The pick in the inventory, or null when Railway doesn't list it (or lists its environment without access). */
function find(inventory: Inventory, pick: RailwayPick): Found | null {
    for (const project of inventory.projects) {
        for (const environment of project.environments) {
            if (environment.id !== pick.environmentId || !environment.canAccess) continue;
            const service = environment.services.find((s) => s.serviceId === pick.serviceId);
            if (service !== undefined) return { pick, project, environment, service };
        }
    }

    return null;
}

/** Why the picks can't be imported, naming each one as well as the inventory can. */
function refusal(inventory: Inventory, missing: RailwayPick[]): ValidationException {
    const environments = new Map<string, { environment: InventoryEnvironment; project: InventoryProject }>();
    const services = new Map<string, string>();
    for (const project of inventory.projects) {
        for (const environment of project.environments) {
            environments.set(environment.id, { environment, project });
            for (const service of environment.services) services.set(service.serviceId, service.name);
        }
    }

    const closed: string[] = [];
    const unknown: string[] = [];
    for (const pick of missing) {
        const at = environments.get(pick.environmentId);
        const name = services.get(pick.serviceId) ?? pick.serviceId;
        if (at !== undefined && !at.environment.canAccess) {
            const label = __(':environment in :project', { environment: at.environment.name, project: at.project.name });
            if (!closed.includes(label)) closed.push(label);
        } else {
            unknown.push(`${name} (${at?.environment.name ?? pick.environmentId})`);
        }
    }

    const messages = [__('Nothing was imported.')];
    if (closed.length > 0) messages.push(__('This token can’t open :environments.', { environments: closed.join(', ') }));
    if (unknown.length > 0) messages.push(__('Railway doesn’t list :services for this token. Refresh the list and pick again.', { services: unknown.join(', ') }));

    return ValidationException.withMessages({ services: messages.join(' ') });
}
