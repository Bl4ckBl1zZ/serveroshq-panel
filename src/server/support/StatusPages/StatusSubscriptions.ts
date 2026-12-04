/**
 * App\Support\StatusPages\StatusSubscriptions (app/Support/StatusPages/StatusSubscriptions.php):
 * email subscriptions to a status page, confirmed by email, and the update emails sent to
 * confirmed subscribers when an incident is posted or a listed monitor goes down or comes back.
 */
import { Limit } from '@/server/enums/Limit';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Mail, Unsubscribes } from '@/server/mail';
import { StatusPageUpdate } from '@/server/mail/StatusPageUpdate';
import { StatusSubscribeConfirm } from '@/server/mail/StatusSubscribeConfirm';
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import type { MonitorIncident } from '@/server/models/MonitorIncident';
import type { StatusIncident } from '@/server/models/StatusIncident';
import type { StatusIncidentUpdate } from '@/server/models/StatusIncidentUpdate';
import { StatusPage } from '@/server/models/StatusPage';
import type { StatusSubscriber } from '@/server/models/StatusSubscriber';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { phpRound } from '@/server/support/Integrations/cloud';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { FleetStatusReport } from './FleetStatusReport';
import { StatusReport } from './StatusReport';

type AnyPage = StatusPage | WorkspaceStatusPage;

const RESEND_AFTER_MINUTES = 60;

export class StatusSubscriptions {
    static readonly phpClass = 'App\\Support\\StatusPages\\StatusSubscriptions';

    /** @throws RuntimeException when the page can't take more subscribers. */
    static async subscribe(page: AnyPage, email: string): Promise<StatusSubscriber> {
        const address = Unsubscribes.normalise(email);
        let subscriber = (await page.subscribers().where('email', address).first()) as StatusSubscriber | null;

        if (subscriber === null) {
            const workspace = await StatusSubscriptions.workspaceOf(page);
            const limit = workspace.isActive() ? workspace.limitOf(Limit.StatusSubscribers) : 0;
            if (limit !== null && (await page.subscribers().count()) >= limit) {
                throw new RuntimeException('This status page can’t take more subscribers right now.');
            }
            subscriber = (await page.subscribers().create({ email: address, token: Str.random(48) })) as StatusSubscriber;
        }

        const due = subscriber.confirm_sent_at === null || subscriber.confirm_sent_at.lt(now().subMinutes(RESEND_AFTER_MINUTES));
        if (subscriber.confirmed_at === null && due) {
            await subscriber.forceFill({ confirm_sent_at: now() }).save();
            subscriber.setRelation('subscribable', page);
            await Mail.to(address).queue(new StatusSubscribeConfirm(subscriber as never, await StatusSubscriptions.title(page)));
        }

        return subscriber;
    }

    static async incident(incident: StatusIncident): Promise<void> {
        const update = (await incident.updates().first()) as StatusIncidentUpdate | null;
        if (update === null) return;

        let subject: string;
        if (incident.state === 'resolved') subject = `Resolved: ${incident.title}`;
        else if ((await incident.updates().count()) === 1) subject = incident.title;
        else subject = `Update: ${incident.title}`;
        const states: Record<string, string> = { investigating: 'Investigating', identified: 'Identified', monitoring: 'Monitoring', resolved: 'Resolved' };

        await StatusSubscriptions.send(await StatusSubscriptions.pagesForIncident(incident), subject, incident.title, states[update.state] ?? update.state, update.message);
    }

    static async outage(monitor: Monitor, incident: MonitorIncident | null, down: boolean): Promise<void> {
        const pages = await StatusSubscriptions.pagesForMonitor(monitor);
        if (pages.length === 0) return;

        if (down) {
            await StatusSubscriptions.send(pages, `${monitor.name} is down`, `${monitor.name} is down`, 'Down', 'Our checks can’t reach it right now. We’ll email again when it’s back.');
        } else {
            const minutes = incident ? Math.max(1, Math.trunc(phpRound(incident.started_at.diffInSeconds(now()) / 60))) : null;
            await StatusSubscriptions.send(
                pages,
                `${monitor.name} is back up`,
                `${monitor.name} is back up`,
                'Resolved',
                minutes ? `It’s answering again, after ${minutes} ` + (minutes === 1 ? 'minute' : 'minutes') + ' down.' : 'It’s answering again.',
            );
        }
    }

    static async pagesForIncident(incident: StatusIncident): Promise<AnyPage[]> {
        const pages: AnyPage[] = [];
        const machinePage = incident.machine_id ? ((await StatusPage.query().where('machine_id', incident.machine_id).first()) as StatusPage | null) : null;
        if (machinePage !== null && (await machinePage.live()) && machinePage.public) pages.push(machinePage);

        const workspace = await incident.related<Workspace>('workspace');
        const fleet = await workspace.related<WorkspaceStatusPage | null>('fleetStatusPage');
        const machine = incident.machine_id ? await incident.related<Machine | null>('machine') : null;
        if (fleet !== null && (await fleet.live()) && fleet.public && (machine === null || (await fleet.covers(machine)))) {
            pages.push(fleet);
        }

        return pages;
    }

    static async pagesForMonitor(monitor: Monitor): Promise<AnyPage[]> {
        const pages: AnyPage[] = [];
        const machine = monitor.machine_id !== null ? await monitor.related<Machine | null>('machine') : null;

        if (machine !== null) {
            const page = await machine.related<StatusPage | null>('statusPage');
            if (page !== null && (await page.live()) && page.public && (await StatusSubscriptions.lists(new StatusReport(page), monitor))) {
                pages.push(page);
            }
        }

        const workspace = await monitor.related<Workspace>('workspace');
        const fleet = await workspace.related<WorkspaceStatusPage | null>('fleetStatusPage');
        if (fleet !== null && (await fleet.live()) && fleet.public) {
            const shown =
                machine !== null
                    ? (await fleet.covers(machine)) && (await StatusSubscriptions.lists(new StatusReport(await FleetStatusReport.pageFor(machine, fleet.show_uptime)), monitor))
                    : (fleet.monitors ?? []).includes(monitor.id);
            if (shown) pages.push(fleet);
        }

        return pages;
    }

    private static async lists(report: StatusReport, monitor: Monitor): Promise<boolean> {
        return (await report.monitors()).some((row) => row.key === 'monitor:' + monitor.id);
    }

    private static async send(pages: AnyPage[], subject: string, heading: string, state: string, message: string): Promise<void> {
        const sent = new Set<string>();
        for (const page of pages) {
            for await (const subscriber of page.subscribers().whereNotNull('confirmed_at').lazy()) {
                const s = subscriber as StatusSubscriber;
                if (sent.has(s.email) || (await Unsubscribes.has(s.email))) continue;
                sent.add(s.email);
                s.setRelation('subscribable', page);
                await Mail.to(s.email).queue(new StatusPageUpdate(s as never, await StatusSubscriptions.title(page), subject, heading, state, message));
            }
        }
    }

    static async title(page: AnyPage): Promise<string> {
        if (page.title) return page.title;

        return page instanceof WorkspaceStatusPage ? (await page.related<Workspace>('workspace')).name : (await page.related<Machine>('machine')).name;
    }

    private static async workspaceOf(page: AnyPage): Promise<Workspace> {
        return page instanceof WorkspaceStatusPage ? page.related<Workspace>('workspace') : (await page.related<Machine>('machine')).related<Workspace>('workspace');
    }
}
