/**
 * App\Support\Integrations\Servers\RunsCommands: a provider that can run a command inside a
 * server without SSH (Proxmox through the QEMU guest agent). ServerOperations runs the
 * install script once runner() says READY; at NEVER the person gets the one-line command.
 */
import type { Integration } from '@/server/models/Integration';
import type { Provider } from '../Provider';
import type { CommandRun } from './CommandRun';

export const RunsCommandsState = {
    READY: 'ready',
    WAITING: 'waiting',
    NEVER: 'never',
} as const;

export interface RunsCommands {
    /** Whether a command can be run in the server now: READY, WAITING or NEVER. */
    runner(integration: Integration, id: string): Promise<string>;
    /** Starts a bash script as root and returns a handle to ask about it. */
    run(integration: Integration, id: string, script: string): Promise<string>;
    /** How it went, or null while it's still running. */
    ran(integration: Integration, id: string, handle: string): Promise<CommandRun | null>;
}

export function runsCommands(provider: Provider | null): provider is Provider & RunsCommands {
    return provider !== null && provider.implements('RunsCommands');
}
