/** What the service group dialog lists: a machine's services, and the group each one is in now. */
import type { Service } from '@/ui/components/machines/serviceFormat';
import type { GroupDialogItem } from '@/ui/components/workspace/GroupDialog';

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
