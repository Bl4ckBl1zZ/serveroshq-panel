/**
 * App\Notifications\WorkspaceInvitationSent: an invitation to join a workspace.
 *
 *   await Notification.route('mail', invitation.email).notify(new WorkspaceInvitationSent(invitation, plainToken));
 */
import { route } from '@/server/http/router';
import { config } from '@/server/laravel/config';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { BrandMail } from '@/server/mail/BrandMail';
import type { Model } from '@/server/orm/Model';
import { MailMessage } from './MailMessage';
import { Notification } from './Notification';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Invitation = Model & Record<string, any>;

/** WorkspaceInvitation::EXPIRES_AFTER_DAYS. */
const EXPIRES_AFTER_DAYS = 7;

export class WorkspaceInvitationSent extends Notification {
    static override phpClass = 'App\\Notifications\\WorkspaceInvitationSent';

    constructor(
        public invitation: Invitation,
        public plainToken: string,
    ) {
        super();
    }

    override via(): string[] {
        return ['mail'];
    }

    acceptUrl(): string {
        return String(config('app.url') ?? '').replace(/\/+$/, '') + route('invitations.show', this.plainToken, false);
    }

    override async toMail(): Promise<MailMessage> {
        const workspace = await this.invitation.related<any>('workspace');
        const inviter: string = (await this.invitation.inviterName()) ?? 'Someone';
        const role = this.invitation.role as WorkspaceRole;
        const mail = new MailMessage()
            .subject(`Join ${workspace.name} on ServerOS`)
            .line(`${inviter} invited you to the ${workspace.name} workspace on ServerOS as a ${WorkspaceRole.label(role)}.`)
            .action('Accept invitation', this.acceptUrl())
            .line(`This invitation expires in ${EXPIRES_AFTER_DAYS} days. If you weren’t expecting it, you can ignore this email.`);

        const as = {
            owner: 'an Owner, with full access, billing included.',
            admin: 'an Admin, with access to everything but billing.',
            member: 'a Member, so you can work with its machines and services.',
            viewer: 'a Viewer, so you can see everything without changing it.',
        }[role];
        return BrandMail.apply(mail, {
            image: 'invite',
            heading: `Join ${workspace.name}`,
            paragraphs: [`${inviter} invited you to the ${workspace.name} workspace on ServerOS as ${as}`],
            button: { label: 'Accept invitation', url: this.acceptUrl() },
            note: `The invitation expires in ${EXPIRES_AFTER_DAYS} days. If you weren’t expecting it, ignore this email and nothing changes.`,
        });
    }
}
