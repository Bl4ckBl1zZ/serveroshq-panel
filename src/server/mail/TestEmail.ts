/**
 * App\Mail\TestEmail: the admin's "send a test email".
 */
import { config } from '@/server/laravel/config';
import { Mailable, type MailContent, type MailEnvelope } from './Mailable';
import { escapeHtml } from './views';

export class TestEmail extends Mailable {
    static override phpClass = 'App\\Mail\\TestEmail';

    override envelope(): MailEnvelope {
        return { subject: 'ServerOS test email' };
    }

    override content(): MailContent {
        return {
            htmlString: `<p style="font-family:sans-serif;font-size:14px">If you can read this, ServerOS email works. Sent through <strong>${escapeHtml(String(config('mail.default') ?? ''))}</strong>.</p>`,
        };
    }
}
