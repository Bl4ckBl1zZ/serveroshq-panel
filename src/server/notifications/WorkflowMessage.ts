/**
 * App\Notifications\WorkflowMessage: an email a workflow's "send email" step sends.
 *
 *   await Notification.route('mail', emails).notify(new WorkflowMessage(subject, message, workspace.name, owner.email, bad, poweredBy));
 */
import { MailMessage } from './MailMessage';
import { Notification } from './Notification';

export class WorkflowMessage extends Notification {
    static override phpClass = 'App\\Notifications\\WorkflowMessage';

    constructor(
        public subject: string,
        public message: string,
        public from: string,
        public replyTo: string | null = null,
        public bad = true,
        public poweredBy: string | null = null,
    ) {
        super();
    }

    override via(): string[] {
        return ['mail'];
    }

    override toMail(): MailMessage {
        const mail = new MailMessage().subject(this.subject).greeting(this.subject);
        if (this.bad) mail.error();
        if (this.replyTo !== null) mail.replyTo(this.replyTo, this.from);
        for (const paragraph of this.message.trim().split(/(?:\r\n|\n|\r){2,}/)) {
            if (paragraph !== '') mail.line(paragraph);
        }
        mail.salutation(this.from);
        mail.line(
            this.poweredBy !== null
                ? `Sent by the workspace “${this.from}” with a [ServerOS](${this.poweredBy}) workflow. ServerOS didn’t write this message.`
                : `Sent by the workspace “${this.from}” with a workflow.`,
        );
        return mail;
    }
}
