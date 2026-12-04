/**
 * App\Notifications\SshAccessNotice: SSH access requested / approved / declined /
 * given / waiting for a key.
 */
import { BrandMail } from '@/server/mail/BrandMail';
import type { Model } from '@/server/orm/Model';
import { MailMessage } from './MailMessage';
import { Notification } from './Notification';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Access = Model & Record<string, any>;
export type SshAccessKind = 'requested' | 'approved' | 'declined' | 'given' | 'waiting_key';

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');

export class SshAccessNotice extends Notification {
    static override phpClass = 'App\\Notifications\\SshAccessNotice';

    constructor(
        public access: Access,
        public kind: SshAccessKind,
        public by: ({ name: string } & object) | null = null,
    ) {
        super();
    }

    override via(): string[] {
        return ['mail'];
    }

    override async toMail(): Promise<MailMessage> {
        const machineModel = await this.access.related<any>('machine');
        const workspaceModel = await this.access.related<any>('workspace');
        const machine: string = machineModel.name;
        const workspace: string = workspaceModel.name;
        const person: string = await this.access.personName();
        const by = this.by?.name ?? 'Someone';
        const login: string = this.access.login;
        const address = machineModel.ip_address;
        const command = filled(address) ? `ssh ${login}@${address}` : null;
        // SshAccess::tabUrl / reviewUrl.
        const tabUrl = workspaceModel.url(`/machines/${machineModel.id}/access`);
        const reviewUrl = workspaceModel.url(`/machines/${this.access.machine_id}/access/${this.access.id}`);

        let subject: string;
        let heading: string;
        let paragraphs: string[];
        let button: { label: string; url: string };
        switch (this.kind) {
            case 'requested':
                subject = `${person} asked for SSH access to ${machine}`;
                heading = `${person} asked for SSH access`;
                paragraphs = [
                    `${person} wants to sign in to ${machine} in ${workspace} as ${login}, with the key ${this.access.fingerprint}.`,
                    ...(this.access.note !== null ? [`Their note: ${this.access.note}`] : []),
                    'Approve it and ServerOS adds their key. Turn it down and nothing changes on the machine.',
                ];
                button = { label: 'Review the request', url: reviewUrl };
                break;
            case 'approved':
                subject = `You have SSH access to ${machine}`;
                heading = 'Your access was approved';
                paragraphs = [
                    `${by} approved your SSH access to ${machine}. ServerOS is adding your key to the ${login} login.`,
                    ...(command !== null ? [`Once it’s added, sign in with: ${command}`] : []),
                ];
                button = { label: 'See access', url: tabUrl };
                break;
            case 'declined':
                subject = `Your SSH access to ${machine} was turned down`;
                heading = 'Your request was turned down';
                paragraphs = [`${by} turned down your request for SSH access to ${machine}. Nothing changed on the machine.`];
                button = { label: 'See access', url: tabUrl };
                break;
            case 'waiting_key':
                subject = `${by} gave you SSH access to ${machine}`;
                heading = 'Add your key to finish';
                paragraphs = [`${by} gave you SSH access to ${machine} in ${workspace}, as ${login}. Add the public key from your computer and ServerOS puts it on the machine.`];
                button = { label: 'Add your key', url: tabUrl };
                break;
            default:
                subject = `${by} gave you SSH access to ${machine}`;
                heading = 'You have SSH access';
                paragraphs = [
                    `${by} gave you SSH access to ${machine} in ${workspace}, as ${login}, with the key ${this.access.fingerprint}.`,
                    ...(command !== null ? [`Once it’s added, sign in with: ${command}`] : []),
                ];
                button = { label: 'See access', url: tabUrl };
        }

        const mail = new MailMessage().subject(subject).line(paragraphs[0]).action(button.label, button.url);
        return BrandMail.apply(mail, {
            image: 'invite',
            heading,
            paragraphs,
            button,
            note: this.kind === 'requested' ? `You get this because you manage members of ${workspace}.` : `You get this because you’re in ${workspace}.`,
        });
    }
}
