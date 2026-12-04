/**
 * The listener registry: app/Listeners classes and where their ports live. A listener
 * string 'App\\Listeners\\X@method' resolves to the class exported as `X` from the
 * module below; a missing module/line or a method wrapped in notPorted means "not
 * ported" (the dispatcher skips it with a warning). ONE LINE PER LISTENER MODULE.
 *
 *   const cls = await loadListenerClass('App\\Listeners\\RecordAccountEvents');
 */
import { isNotPorted } from '@/server/http/types';

export const listenerModules: Record<string, () => Promise<Record<string, unknown>>> = {
    'App\\Listeners\\PointDomainsAtCloudflare': () => import('./PointDomainsAtCloudflare'),
    'App\\Listeners\\RecordAccountEvents': () => import('./RecordAccountEvents'),
    'App\\Listeners\\SignOutOtherSessions': () => import('./SignOutOtherSessions'),
    'Illuminate\\Auth\\Listeners\\SendEmailVerificationNotification': () => import('./SendEmailVerificationNotification'),
};

/** port/manifest/events.json listener_classes. */
export const listenerManifest = ['App\\Listeners\\PointDomainsAtCloudflare', 'App\\Listeners\\RecordAccountEvents', 'App\\Listeners\\SignOutOtherSessions'];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ListenerClass = new () => Record<string, any>;

export async function loadListenerClass(phpClass: string): Promise<ListenerClass | null> {
    const load = listenerModules[phpClass];
    if (!load) return null;
    const mod = await load();
    const cls = mod[phpClass.slice(phpClass.lastIndexOf('\\') + 1)];
    return typeof cls === 'function' && !isNotPorted(cls) ? (cls as ListenerClass) : null;
}

/** Whether 'Class@method' has a real implementation. */
export async function isListenerPorted(listener: string): Promise<boolean> {
    const [cls, method = 'handle'] = listener.split('@');
    const resolved = await loadListenerClass(cls);
    const fn = resolved ? (resolved.prototype as Record<string, unknown>)[method] : undefined;
    return typeof fn === 'function' && !isNotPorted(fn);
}
