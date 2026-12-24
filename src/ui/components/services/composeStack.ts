/** What a Compose stack's menu on the Services page does (from resources/js/pages/workspace/Services.vue). */
import { isManaged } from '@/ui/components/machines/serviceFormat';
import type { WorkspaceService } from '@/ui/components/machines/serviceFilters';
import { describe, errorMessage } from '@/ui/lib/errors';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import servicesRoutes from '@/ui/routes/workspace/machines/services';

export type ActionResult = { ok: true } | { ok: false; error: string };

/** Everything in the stack, also what the page's filters leave out of `shown`. */
export function stackServices(shown: WorkspaceService[], all: WorkspaceService[]): WorkspaceService[] {
    const project = shown[0]?.details?.compose_project;
    if (!project) return shown;

    return all.filter((service) => service.machine.id === shown[0].machine.id && service.details?.compose_project === project);
}

/** What the stack's menu offers: start, stop and restart only reach the services ServerOS manages. */
export function stackRunning(whole: WorkspaceService[]): { anyRunning: boolean; allRunning: boolean } {
    const managed = whole.filter(isManaged);
    const reached = managed.length ? managed : whole;

    return { anyRunning: reached.some((service) => service.status === 'running'), allRunning: reached.every((service) => service.status === 'running') };
}

/** The services to send a remove for: one container ServerOS made takes its whole Compose project. */
export function removeTargets(services: WorkspaceService[]): WorkspaceService[] {
    return [...services.filter((service) => service.origin === 'created').slice(0, 1), ...services.filter((service) => service.origin !== 'created')];
}

/** What a remove sends for one service; volumes of one ServerOS didn't create need the second tick. */
export function removeBody(service: WorkspaceService, deleteData: boolean, deleteAdopted: boolean): Record<string, unknown> {
    return {
        action: 'remove',
        confirm: service.name,
        delete_data: deleteData,
        delete_adopted_volumes: service.origin !== 'created' && deleteData && deleteAdopted,
    };
}

export async function postAction(workspace: string, service: WorkspaceService, body: Record<string, unknown>): Promise<ActionResult> {
    try {
        const response = await fetch(onWorkspace(servicesRoutes.action({ workspace, machine: service.machine.id, service: service.key })).url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
            },
            body: JSON.stringify(body),
        });
        if (response.ok) return { ok: true };

        return { ok: false, error: describe(response.status, await response.json().catch(() => ({}))) };
    } catch (cause) {
        return { ok: false, error: errorMessage(cause) };
    }
}
