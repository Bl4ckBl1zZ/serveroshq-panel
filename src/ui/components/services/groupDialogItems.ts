/** What the service group dialogs list: services (one machine's, or every machine's and the external ones), and the group each one is in now. */
import type { Service } from '@/ui/components/machines/serviceFormat';
import type { GroupDialogItem } from '@/ui/components/workspace/GroupDialog';
import { trans } from '@/ui/lib/i18n';

type MemberGroup = { id: number; name: string; services: string[] };

/** How a group names a service: an app by its app, anything else by its key. */
export function memberKey(service: Service): string {
    return service.app ? `app:${service.app}` : service.key;
}

/** `editing` is the group being edited, left out of the "in another group" labels. */
export function serviceGroupItems(services: Service[], groups: MemberGroup[], editing: number | null = null): GroupDialogItem<string>[] {
    const byKey = new Map<string, Service>();
    for (const service of services) {
        byKey.set(service.key, service);
        byKey.set(memberKey(service), service);
    }

    const inGroup = new Map<string, string>();
    for (const group of groups) {
        if (group.id === editing) continue;
        group.services.forEach((key) => {
            const service = byKey.get(key);
            inGroup.set(service ? memberKey(service) : key, group.name);
        });
    }

    return [...services]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((service) => ({
            id: memberKey(service),
            label: service.label ?? service.app ?? service.found ?? service.name,
            detail: `${service.manager} · ${service.kind}${service.ports.length ? ` · ${service.ports.map((p) => `:${p}`).join(' ')}` : ''}`,
            groupName: inGroup.get(memberKey(service)) ?? null,
        }));
}

/** How a workspace group names a service on a machine (ServiceGroup.serviceRef() on the server). */
export function serviceRef(machineId: number, key: string): string {
    return `machine:${machineId}:${key}`;
}

/** How a workspace group names an external service. */
export function externalRef(id: number): string {
    return `external:${id}`;
}

/** A service as a workspace group lists it. */
export function memberRef(service: Service & { machine: { id: number } }): string {
    return serviceRef(service.machine.id, memberKey(service));
}

type ListedService = Service & { machine: { id: number; name: string } };
type ListedExternal = { id: number; name: string; kind: string; provider: string | null };

/**
 * What the Services page's group dialog lists: every machine's services, then the external
 * services, each with the group it is in now. `editing` is left out of those labels.
 */
export function workspaceGroupItems(services: ListedService[], externals: ListedExternal[], groups: MemberGroup[], editing: number | null = null): GroupDialogItem<string>[] {
    const byRef = new Map<string, string>();
    for (const service of services) {
        byRef.set(serviceRef(service.machine.id, service.key), memberRef(service));
        byRef.set(memberRef(service), memberRef(service));
    }

    const inGroup = new Map<string, string>();
    for (const group of groups) {
        if (group.id === editing) continue;
        group.services.forEach((member) => inGroup.set(byRef.get(member) ?? member, group.name));
    }

    const listed = [...services]
        .sort((a, b) => a.machine.name.localeCompare(b.machine.name) || a.name.localeCompare(b.name))
        .map((service) => ({
            id: memberRef(service),
            label: service.label ?? service.app ?? service.found ?? service.name,
            detail: `${service.machine.name} · ${service.manager} · ${service.kind}${service.ports.length ? ` · ${service.ports.map((p) => `:${p}`).join(' ')}` : ''}`,
            groupName: inGroup.get(memberRef(service)) ?? null,
        }));
    const outside = [...externals]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((external) => ({
            id: externalRef(external.id),
            label: external.name,
            detail: [trans('External'), external.provider, external.kind].filter(Boolean).join(' · '),
            groupName: inGroup.get(externalRef(external.id)) ?? null,
        }));

    return [...listed, ...outside];
}
