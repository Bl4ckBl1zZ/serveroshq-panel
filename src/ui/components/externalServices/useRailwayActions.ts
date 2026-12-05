/**
 * Asks Railway, through the panel (RailwayServiceController), to restart, redeploy, stop, roll
 * back or resize a service imported from it. One request at a time; each reloads what Railway
 * says about the service, and the toast the server flashes shows by itself.
 */
import { useRef, useState } from 'react';
import type { RailwayAction, RailwayActionBody, RailwayResourcesBody } from '@/ui/components/externalServices/railway';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import railwayRoutes from '@/ui/routes/workspace/external-services/railway';

/** What an action reloads: the service too, as its status in the title follows Railway's. */
export const RAILWAY_RELOAD = ['service', 'railway', 'railwayDeployments', 'errors', 'flash'];

/** ...and a resize, the limits it changed (only read again then: they cost a Railway request). */
export const RAILWAY_RESIZE_RELOAD = [...RAILWAY_RELOAD, 'railwayLimits'];

/** The request running now. */
export type RailwayBusy = RailwayAction | 'resize' | null;

type Errors = Record<string, string>;

/** The first error under one of `keys`, else any, else a plain retry. */
export function railwayError(errors: Errors, keys: string[]): string {
    for (const key of keys) {
        if (errors[key]) return errors[key];
    }

    return Object.values(errors)[0] ?? trans('That didn’t work. Try again.');
}

export type RailwayRunOptions = {
    /** For rollback and cancel. */
    deploymentId?: string;
    onSuccess?: () => void;
    /** Railway's refusal; a toast says it when this isn't given. */
    onError?: (message: string) => void;
};

export type RailwayResizeOptions = {
    onSuccess?: () => void;
    onError?: (errors: Errors) => void;
};

export function useRailwayActions(workspace: string, externalService: number) {
    const [busy, setBusy] = useState<RailwayBusy>(null);
    // Set at once, so a second click before the next render is ignored.
    const running = useRef(false);
    const args = { workspace, externalService };

    function run(action: RailwayAction, options: RailwayRunOptions = {}): void {
        if (running.current) return;
        running.current = true;
        const body: RailwayActionBody = options.deploymentId ? { action, deployment_id: options.deploymentId } : { action };

        router.post(onWorkspace(railwayRoutes.action(args)).url, body, {
            preserveScroll: true,
            only: RAILWAY_RELOAD,
            onStart: () => setBusy(action),
            onSuccess: () => options.onSuccess?.(),
            onError: (errors) => {
                const message = railwayError(errors, ['railway', 'action', 'deployment_id']);
                if (options.onError) options.onError(message);
                else toast.error(message);
            },
            onFinish: () => {
                running.current = false;
                setBusy(null);
            },
        });
    }

    function resize(body: RailwayResourcesBody, options: RailwayResizeOptions = {}): void {
        if (running.current) return;
        running.current = true;

        router.put(onWorkspace(railwayRoutes.resources(args)).url, body, {
            preserveScroll: true,
            only: RAILWAY_RESIZE_RELOAD,
            onStart: () => setBusy('resize'),
            onSuccess: () => options.onSuccess?.(),
            onError: (errors) => options.onError?.(errors),
            onFinish: () => {
                running.current = false;
                setBusy(null);
            },
        });
    }

    return { busy, run, resize };
}