/**
 * Mail, Laravel-shaped:
 *
 *   import { Mail, Mailable } from '@/server/mail';
 *   await Mail.to(user.email).send(new TestEmail());
 *
 * Mailables (app/Mail -> src/server/mail/<Name>.ts) are listed in `mailableModules` so
 * queued mail can be restored by any process. ONE LINE PER MAILABLE.
 */
import { reportUsing } from '@/server/log';
import { registerPhpClassLoaders, type PhpClass } from '@/server/queue/serialize';
import { TransportException } from './transports';

export { Mail, MailManager, MailFake, Mailer, PendingMail, Message, SendQueuedMailable, type MailableRef, type MailCallback } from './MailManager';
export { Mailable, isMailable, shouldQueueMailable, type MailContent, type MailEnvelope, type MailHeaders, type MailAttachment, type Recipient } from './Mailable';
export { Address, Email, Envelope, Headers, SentMessage, addresses, type AddressInput } from './Email';
export {
    ArrayTransport,
    FailoverTransport,
    LogTransport,
    ResendTransport,
    RoundRobinTransport,
    SmtpTransport,
    TransportException,
    createTransport,
    type Transport,
    type TransportFactory,
} from './transports';
export { MailViews, escapeHtml, brandText, advisoryText, fallbackHtml } from './views';
export { BrandMail, asset, type BrandContent } from './BrandMail';
export { Unsubscribes } from './Unsubscribes';

/** port/manifest/mail.json mailables. */
export const mailableModules: Record<string, () => Promise<Record<string, unknown>>> = {
    'App\\Mail\\StatusPageUpdate': () => import('./StatusPageUpdate'),
    'App\\Mail\\StatusSubscribeConfirm': () => import('./StatusSubscribeConfirm'),
    'App\\Mail\\TestEmail': () => import('./TestEmail'),
};

registerPhpClassLoaders({
    'Illuminate\\Mail\\SendQueuedMailable': async () => (await import('./MailManager')).SendQueuedMailable as unknown as PhpClass,
    ...Object.fromEntries(
        Object.entries(mailableModules).map(([cls, load]) => [cls, async () => (await load())[cls.slice(cls.lastIndexOf('\\') + 1)] as PhpClass | undefined]),
    ),
});

/**
 * bootstrap/app.php: `$exceptions->report(fn (TransportExceptionInterface $e) => MailHealth::record($e))`.
 * A mail transport error reported anywhere is kept in recent failures (admin mail page).
 */
reportUsing(async (e) => {
    if (!(e instanceof TransportException)) return;
    const { MailHealth } = await import('./MailHealth');
    await MailHealth.record(e);
});
