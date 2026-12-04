/**
 * App\Notifications\EmailChanged: sent to the old address when the email changes.
 *
 *   await Notification.route('mail', previous).notify(new EmailChanged(user.name, user.email));
 */
import { config } from '@/server/laravel/config';
import { BrandMail } from '@/server/mail/BrandMail';
import { MailMessage } from './MailMessage';
import { Notification } from './Notification';

export class EmailChanged extends Notification {
    static override phpClass = 'App\\Notifications\\EmailChanged';

    constructor(
        public name: string,
        public newEmail: string,
    ) {
        super();
    }

    override via(): string[] {
        return ['mail'];
    }

    override toMail(): MailMessage {
        const line = `The email on your ServerOS account was changed to ${this.newEmail}. ServerOS emails, sign-in and password resets go there now.`;
        const support = String(config('mail.support.address') ?? '');
        const note = `If you didn’t do this, email ${support} straight away and we’ll help you get your account back.`;
        return BrandMail.apply(new MailMessage().subject('Your ServerOS email was changed').greeting(`Hi ${this.name},`).line(line).line(note), {
            image: 'verify',
            heading: 'Your email was changed',
            paragraphs: [line],
            note,
        });
    }
}
