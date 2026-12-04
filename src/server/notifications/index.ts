/**
 * Notifications, Laravel-shaped:
 *
 *   import { Notification, notify, MailMessage } from '@/server/notifications';
 *   await notify(user, new MonitorAlert(subject, lines, url, true));
 *   await Notification.route('mail', 'sam@example.com').notify(new EmailChanged(name, email));
 *   Notification.fake(); Notification.assertSentTo(user, MonitorAlert);
 *
 * Notification classes (app/Notifications -> src/server/notifications/<Name>.ts) are
 * listed in `notificationModules` so queued ones can be restored by any process.
 * ONE LINE PER NOTIFICATION.
 */
import { registerPhpClassLoaders, registerPhpClass, type PhpClass } from '@/server/queue/serialize';
import { AnonymousNotifiable } from './Notification';

export { Notification as BaseNotification, AnonymousNotifiable, routeNotificationFor, shouldQueueNotification, type Notifiable } from './Notification';
export {
    Notification,
    ChannelManager,
    NotificationFake,
    MailChannel,
    DatabaseChannel,
    SendQueuedNotifications,
    notify,
    notifyNow,
    type Channel,
    type NotificationRef,
    type SentCallback,
} from './NotificationManager';
export { MailMessage, type MailView } from './MailMessage';

/** port/manifest/mail.json notifications, plus the framework's auth notifications. */
export const notificationModules: Record<string, () => Promise<Record<string, unknown>>> = {
    'App\\Notifications\\AccountCreatedForYou': () => import('./AccountCreatedForYou'),
    'App\\Notifications\\EmailChanged': () => import('./EmailChanged'),
    'App\\Notifications\\MonitorAlert': () => import('./MonitorAlert'),
    'App\\Notifications\\SshAccessNotice': () => import('./SshAccessNotice'),
    'App\\Notifications\\VulnerabilityMail': () => import('./VulnerabilityMail'),
    'App\\Notifications\\WeeklySummaryMail': () => import('./WeeklySummaryMail'),
    'App\\Notifications\\WorkflowMessage': () => import('./WorkflowMessage'),
    'App\\Notifications\\WorkspaceInvitationSent': () => import('./WorkspaceInvitationSent'),
    'App\\Notifications\\WorkspaceJoinRequested': () => import('./WorkspaceJoinRequested'),
    'Illuminate\\Auth\\Notifications\\VerifyEmail': () => import('./auth'),
    'Illuminate\\Auth\\Notifications\\ResetPassword': () => import('./auth'),
};

registerPhpClass(AnonymousNotifiable as unknown as PhpClass);
registerPhpClassLoaders({
    'Illuminate\\Notifications\\SendQueuedNotifications': async () => (await import('./NotificationManager')).SendQueuedNotifications as unknown as PhpClass,
    ...Object.fromEntries(
        Object.entries(notificationModules).map(([cls, load]) => [cls, async () => (await load())[cls.slice(cls.lastIndexOf('\\') + 1)] as PhpClass | undefined]),
    ),
});
