/**
 * How the health watchers reach App\Support\Monitors\MonitorAlerts and
 * App\Support\Integrations\Incidents\IncidentRouter (both integrations-core). They are
 * resolved from the container under their PHP names (a test can bind a fake there). Both
 * are ported; a bound fake that lacks a method throws NotPortedError naming it.
 */
import { app } from '@/server/laravel/container';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { NotPortedError } from '@/server/models/hooks/notPorted';
import { IncidentRouter } from '@/server/support/Integrations/Incidents/IncidentRouter';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';

/** The MonitorAlerts methods the watchers call (PHP signatures). */
export interface AlertSender {
    notify(workspace: Workspace, event: string, subject: string, lines: string[], url: string, bad: boolean, actionLabel: string, extra?: Record<string, unknown>): Promise<void> | void;
    resolvedQuietly(workspace: Workspace, event: string, subject: string, lines: string[], url: string, actionLabel: string, extra?: Record<string, unknown>): Promise<void> | void;
    deployNotice(workspace: Workspace, subject: string, lines: string[], url: string, failed: boolean, extra?: Record<string, unknown>): Promise<void> | void;
}

export interface IncidentSender {
    machineOffline(machine: Machine): Promise<void> | void;
    machineOnline(machine: Machine, seconds: number): Promise<void> | void;
}

function guarded<T extends object>(target: object, owner: string): T {
    return new Proxy(target, {
        get(t, prop, receiver) {
            const value = Reflect.get(t, prop, receiver);
            if (typeof prop === 'string' && prop !== 'then' && typeof value !== 'function' && !(prop in t)) {
                return () => {
                    throw new NotPortedError(`${owner}::${prop} (integrations-core)`);
                };
            }
            return typeof value === 'function' ? value.bind(t) : value;
        },
    }) as T;
}

export function monitorAlerts(): AlertSender {
    const alerts = app.make<object>('App\\Support\\Monitors\\MonitorAlerts', () => new MonitorAlerts());
    return guarded<AlertSender>(alerts, 'App\\Support\\Monitors\\MonitorAlerts');
}

export function incidentRouter(): IncidentSender {
    const key = 'App\\Support\\Integrations\\Incidents\\IncidentRouter';
    return guarded<IncidentSender>(app.make<object>(key, () => new IncidentRouter()), key);
}
