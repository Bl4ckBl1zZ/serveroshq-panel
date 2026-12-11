/**
 * App\Support\Deploys\LoadBalancing\LoadBalancerProviders: every load balancer driver a scaled app
 * can use, the built-in ones and any a package registered through Extensions. A container
 * singleton, like AppServiceProvider's `singleton(LoadBalancerProviders::class)`.
 */
import { app } from '@/server/laravel/container';
import { extensions, type Extensions } from '@/server/support/Extensions/Extensions';
import { CloudflareLoadBalancerDriver } from './CloudflareLoadBalancerDriver';
import { CloudLoadBalancerDriver } from './CloudLoadBalancerDriver';
import { EdgeProxyDriver } from './EdgeProxyDriver';
import { EntryProxyDriver } from './EntryProxyDriver';
import { ExternalLoadBalancerDriver } from './ExternalLoadBalancerDriver';
import type { LoadBalancerDriver } from './LoadBalancerDriver';

export class LoadBalancerProviders {
    static readonly phpClass = 'App\\Support\\Deploys\\LoadBalancing\\LoadBalancerProviders';

    private drivers: Record<string, LoadBalancerDriver> = {};

    constructor(private readonly ext: Extensions = extensions()) {
        this.register(new EntryProxyDriver());
        this.register(new CloudflareLoadBalancerDriver());
        this.register(new EdgeProxyDriver());
        this.register(new CloudLoadBalancerDriver());
        this.register(new ExternalLoadBalancerDriver());
    }

    /** app(LoadBalancerProviders::class). */
    static make(): LoadBalancerProviders {
        return app.make<LoadBalancerProviders>(LoadBalancerProviders.phpClass, () => new LoadBalancerProviders());
    }

    register(driver: LoadBalancerDriver): void {
        this.drivers[driver.key()] = driver;
    }

    get(key: string): LoadBalancerDriver | null {
        return this.all()[key] ?? null;
    }

    all(): Record<string, LoadBalancerDriver> {
        const all = { ...this.drivers };
        for (const driver of Object.values(this.ext.loadBalancerDrivers())) all[driver.key()] = driver;
        return all;
    }

    keys(): string[] {
        return Object.keys(this.all());
    }
}
