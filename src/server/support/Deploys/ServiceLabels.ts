/**
 * App\Support\Deploys\ServiceLabels (app/Support/Deploys/ServiceLabels.php): names, icons,
 * hidden and muted services, by a service's identity.

 */
import { ltrim, strval, trim } from '@/server/laravel/php';
import type { Machine } from '@/server/models/Machine';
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

/** sort() on strings (all non-numeric here: identities have a colon or a dot). */
function sorted(list: string[]): string[] {
    return [...list].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

export const ServiceLabels = {
    identity(service: Service): string {
        const app = AppReleases.parse(nameOf(service))?.app ?? null;
        if (app !== null) return `app:${app}`;
        const key = strval(service.key ?? '');

        return key.startsWith('docker:') ? `container:${ltrim(strval(service.name ?? key), '/')}` : key;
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
