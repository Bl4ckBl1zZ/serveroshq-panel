/**
 * App\Support\Integrations\DockerHub\DockerHubApps: apps deployed from a Docker Hub image.
 * Whether the tag has a newer image than the one running (asked of the registry the way the
 * image update checks ask, from the same kept answers), updating onto it, and redeploying
 * when Docker Hub says a new image was pushed.
 */
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { ContainerRegistry } from '@/server/models/ContainerRegistry';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DockerHubApp } from '@/server/models/DockerHubApp';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { ImageDeploy } from '@/server/support/Deploys/ImageDeploy';
import type { ImageReference } from '@/server/support/Images/ImageReference';
import { RegistryClient } from '@/server/support/Images/RegistryClient';
import { IntegrationFailed } from '../IntegrationFailed';
import { asRecord } from '../php';
import { DockerHubRepositories, type HubTag } from './DockerHubRepositories';

type Json = Record<string, unknown>;

function t(text: string, replace: Record<string, string | number> = {}): string {
    return __(text, replace);
}

function jobOf(job: DaemonJob): Json {
    return asRecord(asRecord(job.command).job);
}

async function lastDeployOf(machine: Machine, service: string): Promise<DaemonJob | null> {
    const { AppVersionController } = await import('@/server/http/controllers/AppVersionController');
    return AppVersionController.lastDeployOf(machine, service);
}

export class DockerHubApps {
    static readonly KEY = 'App\\Support\\Integrations\\DockerHub\\DockerHubApps';
    static readonly PUSHES_PER_MINUTE = 10;

    static make(): DockerHubApps {
        return app.bound(DockerHubApps.KEY) ? app.make<DockerHubApps>(DockerHubApps.KEY) : new DockerHubApps();
    }

    private registry(): RegistryClient {
        return RegistryClient.make();
    }

    private repositories(): DockerHubRepositories {
        return DockerHubRepositories.make();
    }

    private queue(): DaemonJobQueue {
        return DaemonJobQueue.make();
    }

    static async login(machine: Machine, image: ImageReference): Promise<ContainerRegistry | null> {
        const workspace = await machine.related<Workspace>('workspace');
        return workspace.containerRegistries().where('host', image.registry).first();
    }

    static hubUrl(image: ImageReference): string | null {
        if (image.registry !== ContainerRegistry.DOCKER_HUB) return null;

        return image.repository.startsWith('library/') ? 'https://hub.docker.com/_/' + image.repository.slice(8) : 'https://hub.docker.com/r/' + image.repository;
    }

    /** Keeps which repository and tag an app was deployed from, and with which account. */
    static async remember(machine: Machine, appName: string, image: ImageReference, digest: string, account: Integration | null): Promise<DockerHubApp> {
        const row = await DockerHubApp.query().firstOrNew({ machine_id: machine.id, service: appName });
        await row
            .forceFill({
                integration_id: account !== null ? account.id : row.integration_id ?? null,
                repository: image.repository,
                tag: image.tag,
                digest,
            })
            .save();

        return row;
    }

    /**
     * The image card on an app's page: what it runs, whether its tag has moved on since, and
     * redeploying on push. Null for apps not deployed from an image.
     */
    async props(machine: Machine, appName: string, canManage: boolean): Promise<Json | null> {
        const live = await ImageDeploy.live(machine, appName);
        if (live === null) return null;
        const image = live.reference;
        const hub = image.registry === ContainerRegistry.DOCKER_HUB;
        const row = await DockerHubApp.query().where('machine_id', machine.id).where('service', appName).first();
        const account = hub ? await DockerHubRepositories.account(machine.workspace_id) : null;

        let latest: string | null = null;
        let error: string | null = null;
        try {
            latest = await this.registry().digest(image, await DockerHubApps.login(machine, image));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            error = e.message;
        }
        let tag: HubTag | null = null;
        if (account !== null && account.status === Integration.CONNECTED && DockerHubRepositories.owns(account, image.repository)) {
            try {
                tag = await this.repositories().tag(account, image.repository, image.tag);
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
            }
        }
        const updating = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', appName).whereIn('state', ['queued', 'running']).latest().first();

        return {
            image: image.display(),
            repository: image.repository,
            tag: image.tag,
            url: DockerHubApps.hubUrl(image),
            running: live.digest,
            latest,
            behind: latest !== null && latest !== live.digest,
            error,
            pushedAt: tag?.pushedAt ?? null,
            size: tag?.size ?? null,
            updating: updating?.id ?? null,
            account: account === null ? null : { id: account.id, label: account.label },
            push: !hub
                ? null
                : {
                      on: Boolean(row?.redeploy_on_push),
                      available: account !== null,
                      url: canManage && row?.redeploy_on_push ? row.hookUrl() : null,
                      firstDeliveryAt: row?.first_delivery_at?.toIso8601String() ?? null,
                      lastDeliveryAt: row?.last_delivery_at?.toIso8601String() ?? null,
                      lastPushAt: row?.last_push_at?.toIso8601String() ?? null,
                  },
        };
    }

    /** The account page: the login pulls use, its repositories, and the apps deployed from them. */
    async accountProps(integration: Integration): Promise<Json> {
        const list = await this.repositories().list(integration);
        const apps = await DockerHubApp.query().where('integration_id', integration.id).with('machine').orderBy('repository').get();
        const rows: Json[] = [];
        for (const row of apps) {
            const machine = await row.related<Machine>('machine');
            rows.push({
                machine: machine.name,
                app: row.service,
                href: `/machines/${row.machine_id}/services/app:${row.service}`,
                image: row.repository + ':' + row.tag,
                redeploy: row.redeploy_on_push,
                firstDeliveryAt: row.first_delivery_at?.toIso8601String() ?? null,
                lastPushAt: row.last_push_at?.toIso8601String() ?? null,
            });
        }

        return {
            login: await this.repositories().loginState(integration),
            namespaces: list.namespaces,
            repositories: list.repositories.slice(0, 50),
            total: list.repositories.length,
            error: list.error,
            apps: rows,
        };
    }

    /**
     * Turns redeploying on push on or off. Turning it on makes the app's webhook address the
     * first time; a new address replaces the old one. @throws ValidationException
     */
    async setPush(machine: Machine, appName: string, user: User, on: boolean, newAddress = false): Promise<DockerHubApp> {
        const live = await ImageDeploy.live(machine, appName);
        if (live === null || live.reference.registry !== ContainerRegistry.DOCKER_HUB) {
            throw ValidationException.withMessages({ redeploy_on_push: t('Only an app deployed from a Docker Hub image can redeploy when one is pushed.') });
        }
        const account = await DockerHubRepositories.account(machine.workspace_id);
        if (on && account === null) {
            throw ValidationException.withMessages({ redeploy_on_push: t('Connect Docker Hub in Integrations first.') });
        }

        const row =
            (await DockerHubApp.query().where('machine_id', machine.id).where('service', appName).first()) ?? (await DockerHubApps.remember(machine, appName, live.reference, live.digest, account));
        const was = row.redeploy_on_push;
        row.forceFill({
            integration_id: account !== null ? account.id : row.integration_id,
            repository: live.reference.repository,
            tag: live.reference.tag,
            redeploy_on_push: on,
            push_user_id: on ? user.id : row.push_user_id,
        });
        const renewed = on && (row.hook_token === null || newAddress);
        if (renewed) row.newHook();
        await row.save();

        if (was !== on || renewed) {
            const meta: Json = { on, image: live.reference.display() };
            if (was && renewed) meta.new_address = true;
            const workspace = await machine.related<Workspace>('workspace');
            await Activity.record(workspace, 'app.image_push_setting', appName, machine, user, meta);
        }

        return row;
    }

    /** Moves the app onto the newest image of its tag, with everything else as its last deploy had it. @throws RuntimeException */
    async update(machine: Machine, appName: string, user: User): Promise<DaemonJob> {
        const last = await lastDeployOf(machine, appName);
        const found = last === null ? null : ImageDeploy.of(jobOf(last));
        const live = await ImageDeploy.live(machine, appName);
        if (last === null || found === null || live === null) throw new RuntimeException(t('This app wasn’t deployed from an image.'));
        const reason = await this.queue().unavailable(machine, 'deploy');
        if (reason !== null) throw new RuntimeException(reason);
        const digest = await this.registry().digest(found.reference, await DockerHubApps.login(machine, found.reference), true);
        if (digest === live.digest) {
            throw new RuntimeException(t(':app already runs the newest image of :image.', { app: appName, image: found.reference.display() }));
        }

        const job = await this.queue().deploy(machine, user, ImageDeploy.withDigest(jobOf(last), digest) ?? {});
        await DockerHubApp.query().where('machine_id', machine.id).where('service', appName).update({ digest });

        return job;
    }

    /**
     * A delivery to an app's webhook address. Docker Hub signs nothing, so the secret in the
     * address is what proves it, and the payload has to name the app's repository and tag.
     */
    async receive(row: DockerHubApp, payload: Json): Promise<[number, Json]> {
        const at = now();
        await row.forceFill({ first_delivery_at: row.first_delivery_at ?? at, last_delivery_at: at }).save();

        const limit = 'docker-hub-push:' + row.id;
        if (await RateLimiter.tooManyAttempts(limit, DockerHubApps.PUSHES_PER_MINUTE)) {
            return [429, { error: 'Too many deliveries for this app. Try again in a minute.' }];
        }
        await RateLimiter.hit(limit, 60);

        if (!row.redeploy_on_push || row.integration_id === null) {
            return [200, { ignored: 'Redeploying on push is off for this app.' }];
        }
        const repository = asRecord(payload.repository).repo_name;
        const tag = asRecord(payload.push_data).tag;
        if (typeof repository !== 'string' || typeof tag !== 'string' || !/^[\w][\w.-]{0,127}$/.test(tag)) {
            return [422, { error: 'That isn’t a push from Docker Hub.' }];
        }
        if (repository.trim().toLowerCase() !== row.repository.toLowerCase()) {
            return [422, { error: `This address is for ${row.repository}, not ${repository}. Add it to that repository’s webhooks instead.` }];
        }
        if (tag !== row.tag) {
            return [200, { ignored: `Only pushes of ${row.tag} redeploy this app.` }];
        }

        const { RedeployImageApp } = await import('@/server/jobs/RedeployImageApp');
        await RedeployImageApp.dispatch(row.id, tag);

        return [202, { redeploying: row.service }];
    }

    /** After a push of the app's tag: redeploys it when the tag points at a new image. */
    async pushed(row: DockerHubApp): Promise<void> {
        const machine = await row.related<Machine>('machine');
        const appName = row.service;
        const last = await lastDeployOf(machine, appName);
        const found = last === null ? null : ImageDeploy.of(jobOf(last));
        if (last === null || found === null || found.reference.registry !== ContainerRegistry.DOCKER_HUB || found.reference.repository !== row.repository) {
            await this.skipped(row, null, t('it isn’t deployed from that image any more'));

            return;
        }

        let digest: string;
        try {
            digest = await this.registry().digest(found.reference, await DockerHubApps.login(machine, found.reference), true);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await this.skipped(row, null, e.message);

            return;
        }
        await row.forceFill({ last_push_at: now(), last_push_digest: digest }).save();

        const commit = ImageDeploy.commitOf(digest);
        if (digest === ((await ImageDeploy.live(machine, appName))?.digest ?? null) || (await DeployOnPush.alreadyDeploying(machine, appName, commit))) return;

        const user = await DeployOnPush.actorFor(machine, row.push_user_id);
        let reason = user === null ? t('no one in the workspace can deploy it') : await this.queue().unavailable(machine, 'deploy');
        if (user !== null && reason === null) {
            reason = await DeployOnPush.queuePush(machine, appName, user, ImageDeploy.withDigest(jobOf(last), digest) ?? {}, row.tag);
        }
        if (reason !== null) {
            await this.skipped(row, digest, reason);

            return;
        }

        await row.forceFill({ digest }).save();
        const workspace = await machine.related<Workspace>('workspace');
        await Activity.system(workspace, 'app.image_pushed', appName, machine, { image: found.reference.display(), digest: commit.slice(0, 7) });
    }

    private async skipped(row: DockerHubApp, digest: string | null, reason: string): Promise<void> {
        const machine = await row.related<Machine>('machine');
        const workspace = await machine.related<Workspace>('workspace');
        await Activity.system(workspace, 'app.push_skipped', row.service, machine, {
            reason,
            branch: row.tag,
            commit: digest === null ? '' : ImageDeploy.commitOf(digest).slice(0, 7),
        });
    }
}
