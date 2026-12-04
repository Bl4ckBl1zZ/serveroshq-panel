/**
 * Found by the browser sweep (port/SWEEP.md). A production build gives each route bundle (the
 * proxy that renders pages, the /dispatch handler) its own copy of the server modules, while the
 * container, the Event facade and the auth event dispatcher live on globalThis. A listener that
 * one copy registered ran inside a request another copy served and could not see it: sign-ins
 * recorded no account event and the language picked while signed out was not kept, and an
 * account Hetzner turned down was never marked failing. The request scope is one store per process
 * now, and models and IntegrationFailed recognise their copies. Here a second copy stands in for
 * the other bundle.
 */
import { expect, test, vi } from 'vitest';
import * as context from '@/server/context';
import { Machine } from '@/server/models/Machine';
import { User } from '@/server/models/User';
import { Model } from '@/server/orm/Model';

async function secondCopy(): Promise<typeof context> {
    vi.resetModules();
    const copy = await import('@/server/context');
    vi.resetModules();
    return copy;
}

test('another copy of the context module sees the request scope this copy runs', async () => {
    const other = await secondCopy();
    expect(other).not.toBe(context);
    const seen = await context.runScoped(async () => other.scoped('request'), { request: 'the request' });
    expect(seen).toBe('the request');
});

/** What a second bundle's copy of the classes looks like: same PHP classes, other constructors. */
class OtherModel {
    static phpClass = '';
}
Object.defineProperty(OtherModel, Symbol.for('serveros.orm.Model'), { value: true });
class OtherUser extends OtherModel {
    static override phpClass = 'App\\Models\\User';
}

test('a model from another copy of the code is an instance of the same class here', () => {
    const user = new OtherUser();
    expect(Object.getPrototypeOf(user)).not.toBe(User.prototype);
    expect(user instanceof User).toBe(true);
    expect(user instanceof Model).toBe(true);
    expect(user instanceof Machine).toBe(false);
});

test('this copy’s own instances and other values answer as before', () => {
    expect(new User() instanceof User).toBe(true);
    expect(new User() instanceof Model).toBe(true);
    expect(new Machine() instanceof User).toBe(false);
    expect({ phpClass: 'App\\Models\\User' } instanceof User).toBe(false);
    expect(new OtherModel() instanceof User).toBe(false);
    expect((null as unknown as object) instanceof User).toBe(false);
});

test('an IntegrationFailed from another copy of the code is caught as one here', async () => {
    const { IntegrationFailed } = await import('@/server/support/Integrations/IntegrationFailed');
    class OtherIntegrationFailed extends Error {
        static readonly phpClass = 'App\\Support\\Integrations\\IntegrationFailed';
    }
    expect(new OtherIntegrationFailed('no') instanceof IntegrationFailed).toBe(true);
    expect(new Error('no') instanceof IntegrationFailed).toBe(false);
    expect(new IntegrationFailed('no') instanceof IntegrationFailed).toBe(true);
});

test('another copy of Capability has the same cases, so a provider’s list answers can()', async () => {
    const { Capability } = await import('@/server/support/Integrations/Capability');
    vi.resetModules();
    const copy = await import('@/server/support/Integrations/Capability');
    vi.resetModules();
    expect(copy.Capability).not.toBe(Capability);
    expect(copy.Capability.CreateServers).toBe(Capability.CreateServers);
    expect([Capability.Servers, Capability.CreateServers].includes(copy.Capability.CreateServers)).toBe(true);
    expect(copy.Capability.from('dns')).toBe(Capability.Dns);
});
