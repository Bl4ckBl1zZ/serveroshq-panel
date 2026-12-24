/**
 * Events, Laravel-shaped:
 *
 *   import { Event, event } from '@/server/events';
 *   await event(new WorkspaceCreated(workspace, owner));     // event(new X(...))
 *   Event.listen(DeployQueued, (e) => ...);
 *   Event.fake([WorkspaceCreated]); Event.assertDispatched(WorkspaceCreated);
 *
 * Importing this module also routes the guard's auth events (auth/events.ts) through
 * the dispatcher, so boot code (route handler, worker, CLI) should import it once.
 */
import { setAuthEventDispatcher } from '@/server/auth/events';
import { facade } from '@/server/laravel/container';
import { Dispatcher } from './Dispatcher';
import { registerEventBindings } from './EventServiceProvider';

export { Dispatcher, EventFake, eventName, type EventRef, type Listener, type ListenerFn } from './Dispatcher';
export { eventBindings, registerEventBindings } from './EventServiceProvider';
export { DeployQueued } from './DeployQueued';
export { EmailUnsubscribed } from './EmailUnsubscribed';
export { MachinesSwapped } from './MachinesSwapped';
export { WorkspaceCreated } from './WorkspaceCreated';
export * from './framework';

/** The Event facade: a dispatcher with the app's bindings (rebuilt after app.forgetInstances()). */
export const Event = facade<Dispatcher>('events', () => {
    const dispatcher = new Dispatcher();
    registerEventBindings(dispatcher);
    return dispatcher;
});

/** event(new X(...)): dispatch an event. */
export function event(e: object | string, payload: unknown[] = []): Promise<unknown> {
    return Event.dispatch(e, payload);
}

setAuthEventDispatcher((e) => Event.dispatch(e));
