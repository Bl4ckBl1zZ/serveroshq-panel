/**
 * App\Support\Deploys\LoadBalancing\EntryProxyDriver: the default. Traffic enters through the
 * app's own machine and its proxy fans it out to copies over the project's private network.
 */
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { type DriverAvailability, LoadBalancerDriver } from './LoadBalancerDriver';
import type { LoadBalancerOrigin } from './LoadBalancerOrigin';
import { LoadBalancerSyncResult } from './LoadBalancerSyncResult';

export class EntryProxyDriver extends LoadBalancerDriver {
    static readonly phpClass = 'App\\Support\\Deploys\\LoadBalancing\\EntryProxyDriver';
    static readonly KEY = 'entry_proxy';

    key(): string {
        return EntryProxyDriver.KEY;
    }

    name(): string {
        return LoadBalancerDriver.t('Entry machine proxy');
    }

    description(): string {
        return LoadBalancerDriver.t('Traffic enters through the app’s own machine and fans out to copies over the project’s private network.');
    }

     
    async available(entry: Machine): Promise<DriverAvailability> {
        return { usable: true, reason: null, details: { entry: entry.name, address: entry.ip_address } };
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async sync(lb: AppLoadBalancer, entry: Machine, app: string, origins: LoadBalancerOrigin[], user: User | null = null): Promise<LoadBalancerSyncResult> {
        return new LoadBalancerSyncResult({
            state: AppLoadBalancer.ACTIVE,
            mode: EntryProxyDriver.KEY,
            address: entry.ip_address !== '' ? entry.ip_address : null,
        });
    }
}
