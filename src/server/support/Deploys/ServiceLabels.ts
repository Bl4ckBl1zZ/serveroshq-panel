/**
 * App\Support\Deploys\ServiceLabels (app/Support/Deploys/ServiceLabels.php): names, icons,
 * hidden and muted services, by a service's identity.

 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { ltrim, strval, trim } from '@/server/laravel/php';
import type { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import { publicStorageUrl } from '@/server/models/seams';
import { Str } from '@/server/laravel/str';
import type { FileLike } from '@/server/laravel/validation/support';
import { inspectFile } from '@/server/laravel/validation/files';
import { Storage } from '@/server/storage';
import { AppReleases } from './AppReleases';
import { ContainerNames } from './ContainerNames';

type Service = Record<string, unknown>;

function nameOf(service: Service): string | null {
    const name = service.name ?? null;
    return name === null ? null : strval(name);
}

/**
 * A Swarm task container is named `<service>.<slot>.<task id>` (the slot is a node id
 * for a global service). The task id changes every time the task is replaced.
 */
const SWARM_TASK = /^(.+\.(?:\d+|[a-z0-9]{25}))\.[a-z0-9]{25}$/;

function servicesOf(inventory: unknown): Service[] {
    const services = inventory !== null && typeof inventory === 'object' ? (inventory as Service).services : null;
    const list = Array.isArray(services) ? services : services !== null && typeof services === 'object' ? Object.values(services) : [];
    return list.filter((service): service is Service => service !== null && typeof service === 'object');
}

/** sort() on strings (all non-numeric here: identities have a colon or a dot). */
function sorted(list: string[]): string[] {
    return [...list].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

export const ServiceLabels = {
    identity(service: Service): string {
        const app = AppReleases.parse(nameOf(service))?.app ?? null;
        if (app !== null) return `app:${app}`;
        const key = strval(service.key ?? '');

        return key.startsWith('docker:') ? `container:${ltrim(strval(service.name ?? key), '/').replace(SWARM_TASK, '$1')}` : key;
    },

    /**
     * After a scan: a container a group holds that is gone, recreated with a new id,
     * is swapped for the one container in the new scan with the same identity. With
     * no such container, or more than one, the group keeps the old key.
     *
     * A missing member's identity is remembered until it's swapped, comes back or
     * leaves its groups, so a scan taken while the container was being recreated
     * (the old one gone, the new one not up yet) doesn't lose it.
     */
    async followGroups(machine: Machine, before: unknown, after: unknown): Promise<void> {
        const previous = new Map(servicesOf(before).map((service) => [strval(service.key ?? ''), ServiceLabels.identity(service)]));
        const missingKey = `service-groups:missing:${machine.id}`;
        const remembered = ((await Cache.get(missingKey)) ?? {}) as Record<string, string>;
        const stillMissing: Record<string, string> = {};
        const found = new Set<string>();
        const byIdentity = new Map<string, string[]>();
        for (const service of servicesOf(after)) {
            const key = strval(service.key ?? '');
            found.add(key);
            if (!key.startsWith('docker:')) continue;
            const identity = ServiceLabels.identity(service);
            byIdentity.set(identity, [...(byIdentity.get(identity) ?? []), key]);
        }

        // The workspace's groups; only the members on this machine are looked at.
        const groups = await machine.serviceGroups().get();
        // A container sits in one group at most: one already in a group isn't taken again.
        const held = new Set(groups.flatMap((group) => group.servicesOn(machine.id)));
        for (const group of groups) {
            const current = group.services ?? [];
            const next = current.map((member) => {
                if (ServiceGroup.machineOf(member) !== machine.id) return member;
                const key = member.slice(ServiceGroup.serviceRef(machine.id, '').length);
                if (!key.startsWith('docker:') || found.has(key)) return member;
                const identity = previous.get(key) ?? remembered[key];
                if (identity === undefined) return member;
                const matches = byIdentity.get(identity) ?? [];
                if (matches.length !== 1 || held.has(matches[0])) {
                    stillMissing[key] = identity;
                    return member;
                }
                held.add(matches[0]);
                return ServiceGroup.serviceRef(machine.id, matches[0]);
            });
            if (next.some((member, index) => member !== current[index])) {
                await group.forceFill({ services: next }).save();
            }
        }

        if (Object.keys(stillMissing).length > 0) await Cache.put(missingKey, stillMissing, now().addDays(30));
        else if (Object.keys(remembered).length > 0) await Cache.forget(missingKey);
    },

    for(machine: Machine, service: Service): string | null {
        return machine.service_labels?.[ServiceLabels.identity(service)] ?? null;
    },

    async set(machine: Machine, service: Service, label: string | null): Promise<void> {
        const labels = { ...(machine.service_labels ?? {}) };
        label = label === null ? '' : trim(label);
        if (label === '') delete labels[ServiceLabels.identity(service)];
        else labels[ServiceLabels.identity(service)] = label;

        await machine.forceFill({ service_labels: Object.keys(labels).length ? labels : null }).save();
    },

    isHidden(machine: Machine, service: Service): boolean {
        return (machine.hidden_services ?? []).includes(ServiceLabels.identity(service));
    },

    async setHidden(machine: Machine, services: Service[], hidden: boolean): Promise<void> {
        const identities = services.map((service) => ServiceLabels.identity(service));
        const current = machine.hidden_services ?? [];
        const next = sorted(hidden ? [...new Set([...current, ...identities])] : current.filter((id) => !identities.includes(id)));

        machine.forceFill({ hidden_services: next.length ? next : null });
        const listed = machine.inventory?.services ?? [];
        await machine.forceFill({ services_count: ServiceLabels.shownCount(machine, Array.isArray(listed) ? listed : Object.values(listed as object)) }).save();
    },

    logsMuted(machine: Machine, service: Service): boolean {
        return (machine.log_muted_services ?? []).includes(ServiceLabels.identity(service));
    },

    async setLogsMuted(machine: Machine, service: Service, muted: boolean): Promise<void> {
        const identity = ServiceLabels.identity(service);
        const current = machine.log_muted_services ?? [];
        const next = sorted(muted ? [...new Set([...current, identity])] : current.filter((id) => id !== identity));

        await machine.forceFill({ log_muted_services: next.length ? next : null }).save();
    },

    shownCount(machine: Machine, services: unknown[]): number {
        // A scaled app's copies count as the app.
        const shown = services.filter((service) => service !== null && typeof service === 'object'
            && !ServiceLabels.isHidden(machine, service as Service) && !AppReleases.isCopy(service as Service));

        return Math.min(shown.length, 65535);
    },

    display(machine: Machine, service: Service): string {
        return ServiceLabels.for(machine, service)
            ?? AppReleases.parse(nameOf(service))?.app
            ?? ContainerNames.found(service)
            ?? strval(service.name ?? service.key ?? '');
    },

    iconUrl(machine: Machine, service: Service): string | null {
        const path = machine.service_icons?.[ServiceLabels.identity(service)] ?? null;
        return path === null ? null : publicStorageUrl(path);
    },

    /** A service's own icon (an upload), or none: the old file goes. */
    async setIcon(machine: Machine, service: Service, file: FileLike | null): Promise<void> {
        const icons: Record<string, string> = { ...((machine.service_icons as Record<string, string> | null) ?? {}) };
        const identity = ServiceLabels.identity(service);

        if (icons[identity] !== undefined) {
            await Storage.disk('public').delete(icons[identity]);
            delete icons[identity];
        }
        if (file !== null) {
            // UploadedFile::store(dir, 'public'): Str::random(40) plus the extension guessed from the content.
            const extension = (await inspectFile(file)).extension;
            icons[identity] = await Storage.disk('public').putFileAs(`service-icons/${machine.id}`, file, Str.random(40) + (extension ? `.${extension}` : ''));
        }

        await machine.forceFill({ service_icons: Object.keys(icons).length > 0 ? icons : null }).save();
    },
};
