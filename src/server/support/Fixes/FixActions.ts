/**
 * App\Support\Fixes\FixActions (app/Support/Fixes/FixActions.php): the steps the server
 * agent may propose, and the daemon job each one becomes.
 */
import type { Machine } from '@/server/models/Machine';
import { asList, inventoryServices, isArr, mbStrlen, mbSubstr, toStr } from '@/server/support/Ai/php';

export interface FixStep {
    type: string;
    service: string;
    service_name: string;
    why: string;
    command?: string;
}

export class FixActions {
    static readonly TYPES: Record<string, string> = {
        restart: 'Restart a managed service',
        start: 'Start a stopped managed service',
        stop: 'Stop a managed service',
        reload: 'Reload a managed service’s configuration',
        repair: 'Recreate a managed service from how ServerOS deployed it',
        command: 'Run a shell command inside a managed container',
    };

    static readonly MAX_STEPS = 4;

    static readonly MAX_COMMAND = 500;

    static clean(steps: unknown, machine: Machine): FixStep[] {
        const services = new Map<string, Record<string, unknown>>();
        for (const s of inventoryServices(machine.inventory)) services.set(s.key as string, s);
        const out: FixStep[] = [];
        for (const raw of isArr(steps) ? asList(steps) : []) {
            if (!isArr(raw) || out.length >= FixActions.MAX_STEPS) continue;
            const step = raw as Record<string, unknown>;
            const type = toStr(step.type ?? '');
            const key = toStr(step.service ?? '');
            const service = services.get(key);
            const details = isArr(service?.details) ? (service!.details as Record<string, unknown>) : {};
            if (FixActions.TYPES[type] === undefined || service === undefined || details.managed !== 'true') continue;
            const clean: FixStep = {
                type,
                service: key,
                service_name: toStr(service.name ?? key),
                why: mbSubstr(toStr(step.why ?? '').trim(), 0, 400),
            };
            if (type === 'command') {
                const command = toStr(step.command ?? '').trim();
                if (!key.startsWith('docker:') || command === '' || mbStrlen(command) > FixActions.MAX_COMMAND) continue;
                clean.command = command;
            }
            out.push(clean);
        }

        return out;
    }

    static job(step: Record<string, unknown>): [string, Record<string, unknown>] {
        switch (step.type) {
            case 'command':
                return ['service_exec', { type: 'service_exec', service: step.service, command: step.command, timeout_secs: 300 }];
            case 'repair':
                return ['service_repair', { type: 'service_repair', service: step.service }];
            default:
                return ['service_action', { type: 'service_action', service: step.service, action: step.type }];
        }
    }
}
