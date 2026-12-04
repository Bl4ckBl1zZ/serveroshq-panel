/**
 * The events bus: listeners (closures, classes, 'Class@method' strings), parent-class
 * names, wildcards, halting, unported listeners, the app's bindings, the auth bridge and
 * Event.fake's assertions.
 */
import { AssertionError } from 'node:assert';
import { beforeEach, describe, expect, it } from 'vitest';
import { dispatchAuthEvent, Login } from '@/server/auth/events';
import { Cache } from '@/server/laravel/cache';
import { time } from '@/server/laravel/clock';
import { Log } from '@/server/log';
import {
    DeployQueued,
    Dispatcher,
    Event,
    event,
    eventBindings,
    MessageSent,
    Registered,
    TwoFactorAuthenticationChallenged,
    TwoFactorAuthenticationConfirmed,
    TwoFactorAuthenticationEvent,
    WorkspaceCreated,
} from '@/server/events';
import { MAIL_HEALTH_LAST_SENT } from '@/server/events/EventServiceProvider';
import { resetBackgroundFakes } from '@/server/queue/testing';

// Until the harness registers it: unported-listener warnings are once per process otherwise.
beforeEach(() => resetBackgroundFakes());

class Shipped {
    static phpClass = 'Tests\\Events\\Shipped';
    constructor(readonly id: number) {}
}
class ShippedLate extends Shipped {
    static override phpClass = 'Tests\\Events\\ShippedLate';
}

describe('the dispatcher', () => {
    it('calls closures and listener classes in order, with the event', async () => {
        const d = new Dispatcher();
        const seen: string[] = [];
        class Recorder {
            handle(e: Shipped) {
                seen.push(`class:${e.id}`);
            }
        }
        d.listen(Shipped, (e: Shipped) => seen.push(`closure:${e.id}`));
        d.listen('Tests\\Events\\Shipped', Recorder);
        await d.dispatch(new Shipped(7));
        expect(seen).toEqual(['closure:7', 'class:7']);
        expect(d.hasListeners(Shipped)).toBe(true);
        d.forget(Shipped);
        expect(d.hasListeners(Shipped)).toBe(false);
    });

    it('reaches listeners of parent classes', async () => {
        const d = new Dispatcher();
        const seen: string[] = [];
        d.listen(ShippedLate, () => seen.push('late'));
        d.listen(Shipped, () => seen.push('parent'));
        await d.dispatch(new ShippedLate(1));
        expect(seen).toEqual(['late', 'parent']);
    });

    it('passes string events their payload and wildcard listeners the name', async () => {
        const d = new Dispatcher();
        const seen: unknown[] = [];
        d.listen('orders.*', (name: string, payload: unknown[]) => seen.push([name, payload]));
        d.listen('orders.paid', (a: number, b: number) => seen.push(a + b));
        await d.dispatch('orders.paid', [2, 3]);
        expect(seen).toEqual([5, ['orders.paid', [2, 3]]]);
    });

    it('stops at a listener returning false, and until() returns the first answer', async () => {
        const d = new Dispatcher();
        const seen: string[] = [];
        d.listen('x', () => {
            seen.push('a');
            return false;
        });
        d.listen('x', () => seen.push('b'));
        await d.dispatch('x');
        expect(seen).toEqual(['a']);

        const u = new Dispatcher();
        u.listen('y', () => null);
        u.listen('y', () => 'second');
        u.listen('y', () => 'third');
        expect(await u.until('y')).toBe('second');
        expect(await u.dispatch('y')).toEqual([null, 'second', 'third']);
    });

    it('skips unported listeners with one warning', async () => {
        const spy = Log.spy();
        const d = new Dispatcher();
        const seen: string[] = [];
        // Every app listener is ported now; a class with no module is what "not ported" looks like.
        d.listen(DeployQueued, 'App\\Listeners\\NotPortedYet@handle');
        d.listen(DeployQueued, () => seen.push('after'));
        const e = new DeployQueued({} as never, {} as never, ['a.example.com']);
        await d.dispatch(e);
        await d.dispatch(e);
        expect(seen).toEqual(['after', 'after']);
        spy.shouldHaveReceived('warning').withArgs((m: unknown) => String(m).includes('NotPortedYet')).once();
    });

    it('runs the ported MessageSent closure (MailHealth::sent)', async () => {
        await event(new MessageSent({} as never, {}));
        expect(await Cache.get(MAIL_HEALTH_LAST_SENT)).toBe(time());
    });

    it('runs SendEmailVerificationNotification only for unverified users', async () => {
        const { Notification } = await import('@/server/notifications');
        const { VerifyEmail } = await import('@/server/notifications/auth');
        Notification.fake();
        const unverified = { phpClass: 'App\\Models\\User', getKey: () => 1, hasVerifiedEmail: () => false };
        const verified = { getKey: () => 2, hasVerifiedEmail: () => true };
        await event(new Registered(unverified));
        await event(new Registered(verified));
        Notification.assertSentTo(unverified, VerifyEmail);
        Notification.assertNotSentTo(verified, VerifyEmail);
    });
});

describe('bindings', () => {
    it('register all 18 events from the manifest', () => {
        expect(eventBindings).toHaveLength(18);
        const fake = Event.fake();
        fake.assertListening(DeployQueued, 'App\\Listeners\\PointDomainsAtCloudflare');
        fake.assertListening(Registered, 'Illuminate\\Auth\\Listeners\\SendEmailVerificationNotification');
        fake.assertListening(TwoFactorAuthenticationConfirmed, 'App\\Listeners\\SignOutOtherSessions@handle');
        fake.assertListening(Login, 'App\\Listeners\\RecordAccountEvents@login');
        expect(() => fake.assertListening(WorkspaceCreated, 'App\\Listeners\\Nope')).toThrow(
            'Event [App\\Events\\WorkspaceCreated] does not have the [App\\Listeners\\Nope] listener attached to it',
        );
    });

    it('route the guard auth events through Event', async () => {
        const fake = Event.fake([Login]);
        await dispatchAuthEvent(new Login('web', { id: 1 }, false));
        fake.assertDispatched(Login, (e: Login) => e.guard === 'web');
    });
});

describe('Event.fake', () => {
    it('records events instead of running listeners', async () => {
        const seen: number[] = [];
        Event.listen(Shipped, (e: Shipped) => seen.push(e.id));
        Event.fake();
        await event(new Shipped(1));
        await event(new Shipped(2));
        expect(seen).toEqual([]);
        Event.assertDispatched(Shipped);
        Event.assertDispatched(Shipped, (e: Shipped) => e.id === 2);
        Event.assertDispatched(Shipped, 2);
        Event.assertDispatchedTimes(Shipped, 2);
        Event.assertNotDispatched(Shipped, (e: Shipped) => e.id === 3);
        Event.assertNotDispatched(WorkspaceCreated);
        expect(Event.dispatched(Shipped).map((e: Shipped) => e.id)).toEqual([1, 2]);
        expect(Event.hasDispatched(ShippedLate)).toBe(false);
    });

    it('fakes only the listed events', async () => {
        const seen: string[] = [];
        Event.listen(Shipped, () => seen.push('shipped'));
        Event.listen('ping', () => seen.push('ping'));
        Event.fake([Shipped]);
        await event(new Shipped(1));
        await event('ping');
        expect(seen).toEqual(['ping']);
        Event.assertDispatched(Shipped);
        Event.assertNotDispatched('ping');
    });

    it('fakeExcept lets the listed ones through', async () => {
        const seen: string[] = [];
        Event.listen(Shipped, () => seen.push('shipped'));
        Event.fakeExcept([Shipped]);
        await event(new Shipped(1));
        await event(new WorkspaceCreated({} as never, {} as never));
        expect(seen).toEqual(['shipped']);
        Event.assertDispatched(WorkspaceCreated);
    });

    it('fails with Laravel messages', async () => {
        Event.fake();
        expect(() => Event.assertDispatched(Shipped)).toThrow(AssertionError);
        expect(() => Event.assertDispatched(Shipped)).toThrow('The expected [Tests\\Events\\Shipped] event was not dispatched.');
        Event.assertNothingDispatched();
        await event(new Shipped(1));
        expect(() => Event.assertDispatchedTimes(Shipped, 2)).toThrow('The expected [Tests\\Events\\Shipped] event was dispatched 1 times instead of 2 times.');
        expect(() => Event.assertNotDispatched(Shipped)).toThrow('The unexpected [Tests\\Events\\Shipped] event was dispatched.');
        expect(() => Event.assertNothingDispatched()).toThrow('1 unexpected events were dispatched');
    });

    it('asks to be faked before asserting', () => {
        expect(() => Event.assertDispatched(Shipped)).toThrow('Events are not faked: call Event.fake() first.');
    });

    it('names 2FA events by their own class, and reaches the parent listener', async () => {
        const seen: string[] = [];
        Event.listen(TwoFactorAuthenticationEvent, () => seen.push('any 2fa'));
        // Challenged, not Confirmed: Confirmed also runs App\\Listeners\\SignOutOtherSessions, which needs a request.
        await event(new TwoFactorAuthenticationChallenged({ id: 1 }));
        expect(seen).toEqual(['any 2fa']);
    });
});
