/**
 * App\Notifications\WorkspaceJoinRequested: someone with the workspace's Google domain
 * asked to join (GoogleTeamAccess).
 */
import { route } from '@/server/http/router';
import { BrandMail } from '@/server/mail/BrandMail';
import { MailMessage } from './MailMessage';
import { Notification } from './Notification';

export class WorkspaceJoinRequested extends Notification {
    static override phpClass = 'App\\Notifications\\WorkspaceJoinRequested';

    constructor(
        public workspace: { name: string; slug: string } & object,
        public requester: { name: string; email: string } & object,
        public domain: string,
    ) {
        super();
    }

    override via(): string[] {
        return ['mail'];
    }

    membersUrl(): string {
        return `${route('workspace.members.index', { workspace: this.workspace.slug })}#join-requests`;
    }

    override toMail(): MailMessage {
        const name = this.requester.name;
        const line = `${name} (${this.requester.email}) signed in with their ${this.domain} Google account and asked to join ${this.workspace.name}.`;
        const mail = new MailMessage().subject(`${name} asked to join ${this.workspace.name}`).line(line).action('Review the request', this.membersUrl());
        return BrandMail.apply(mail, {
            image: 'invite',
            heading: `${name} asked to join`,
            paragraphs: [line, 'Let them in with a role, or turn the request down, from Members.'],
            button: { label: 'Review the request', url: this.membersUrl() },
            note: `You get this because you manage members of ${this.workspace.name}.`,
        });
    }
}
