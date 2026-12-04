/**
 * App\Support\Integrations\Servers\ManagesServers: a provider whose accounts hold servers
 * (Hetzner Cloud, DigitalOcean, Vultr...). Every method talks to the provider's API and
 * throws IntegrationFailed with a message a person can act on. Methods that start
 * something return the id of the provider's action to wait on, or null.
 */
import type { Integration } from '@/server/models/Integration';
import type { Provider } from '../Provider';
import type { ActionState } from './ActionState';
import type { NewServer } from './NewServer';
import type { Server } from './Server';
import type { ServerPlans } from './ServerPlans';
import type { ServerRules } from './ServerRules';
import type { ServerType } from './ServerType';
import type { Snapshot } from './Snapshot';
import type { StartedServer } from './StartedServer';

export interface ManagesServers {
    servers(integration: Integration): Promise<Server[]>;
    server(integration: Integration, id: string): Promise<Server | null>;
    plans(integration: Integration): Promise<ServerPlans>;
    create(integration: Integration, server: NewServer, userData: string): Promise<StartedServer>;
    resizeTypes(integration: Integration, server: Server): Promise<ServerType[]>;
    resize(integration: Integration, id: string, type: string, growDisk: boolean): Promise<string | null>;
    rules(): ServerRules;
    shutdown(integration: Integration, id: string): Promise<string | null>;
    powerOff(integration: Integration, id: string): Promise<string | null>;
    powerOn(integration: Integration, id: string): Promise<string | null>;
    reboot(integration: Integration, id: string): Promise<string | null>;
    powerCycle(integration: Integration, id: string): Promise<string | null>;
    action(integration: Integration, actionId: string): Promise<ActionState>;
    snapshots(integration: Integration, serverId: string): Promise<Snapshot[]>;
    snapshot(integration: Integration, serverId: string, name: string): Promise<Snapshot>;
    deleteSnapshot(integration: Integration, snapshotId: string): Promise<void>;
    delete(integration: Integration, id: string): Promise<void>;
}

export function managesServers(provider: Provider | null): provider is Provider & ManagesServers {
    return provider !== null && provider.implements('ManagesServers');
}
