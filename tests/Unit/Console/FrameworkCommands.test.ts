/**
 * The framework commands through artisan(): queue:work draining the database queue
 * (queued mail and notifications), queue:failed / retry / forget / flush / clear,
 * schedule:run at a travelled time, and model:prune.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { setConfig } from '@/server/laravel/config';
import { Cache } from '@/server/laravel/cache';
import { Http } from '@/server/httpClient';
import { now, time, travelTo } from '@/server/laravel/clock';
import { artisan, commandModules } from '@/server/console/kernel';
import { workerSignals } from '@/server/console/framework';
import { SCHEDULER_HEARTBEAT_KEY } from '@/server/console/schedule';
import { ArrayTransport, Mail, Mailable, type MailContent, type MailEnvelope } from '@/server/mail';
import { ChatPost } from '@/server/models';
import { BaseNotification, MailMessage, notify, Notification } from '@/server/notifications';
import { Job, Queue } from '@/server/queue';
import { FailedJobs } from '@/server/queue/FailedJobs';
import { registerPhpClass } from '@/server/queue/serialize';
import { UserFactory, WorkspaceFactory } from '@tests/factories';

afterEach(() => {
    workerSignals.stopping = false;
});

class Receipt extends Mailable {
    static override phpClass = 'Tests\\Mail\\Receipt';
    constructor(public total: number) {
        super();
    }
    override envelope(): MailEnvelope {
        return { subject: `Receipt ${this.total}` };
    }
    override content(): MailContent {
        return { htmlString: `<p>${this.total}</p>` };
    }
}

class Ping extends BaseNotification {
    static override phpClass = 'Tests\\Notifications\\Ping';
    static override shouldQueue = true;
    constructor(public label: string) {
        super();
    }
    override via(): string[] {
        return ['mail'];
    }
    override toMail(): MailMessage {
        return new MailMessage().subject(`Ping ${this.label}`).line('Hello.');
    }
}

let explode = true;
class Flaky extends Job {
    static override phpClass = 'Tests\\Jobs\\Flaky';
    override handle(): void {
        if (explode) throw new Error('flaky failed');
    }
}
registerPhpClass(Receipt);
registerPhpClass(Ping);
registerPhpClass(Flaky);

const inbox = () => (Mail.mailer('array').getSymfonyTransport() as ArrayTransport).messages().map((m) => m.getOriginalMessage());
const pending = async () => Number(((await db().selectFrom('jobs').select((eb) => eb.fn.countAll().as('n')).executeTakeFirst()) as { n: unknown }).n);

describe('queue:work on the database queue', () => {
    it('sends queued mail and notifications, to a model and on demand', async () => {
        setConfig({ 'queue.default': 'database', 'mail.default': 'array' });
        const user = await UserFactory.new().create({ email: 'ada@example.com' });

        await Mail.to('bo@example.com').queue(new Receipt(42));
        await notify(user, new Ping('model'));
        await Notification.route('mail', 'cy@example.com').notify(new Ping('on demand'));
        expect(await pending()).toBe(3);
        expect(inbox()).toHaveLength(0);

        const { exitCode, output } = await artisan('queue:work --stop-when-empty');
        expect(exitCode).toBe(0);
        expect(output).toContain('Illuminate\\Mail\\SendQueuedMailable');
        expect(output).toContain('DONE');
        expect(await pending()).toBe(0);
        expect(inbox().map((m) => [m.getTo()[0].getAddress(), m.getSubject()])).toEqual([
            ['bo@example.com', 'Receipt 42'],
            ['ada@example.com', 'Ping model'],
            ['cy@example.com', 'Ping on demand'],
        ]);
    });

    it('logs a failure, and queue:failed / retry / forget / flush manage it', async () => {
        setConfig({ 'queue.default': 'database' });
        explode = true;
        await Queue.push(new Flaky());
        await artisan('queue:work --stop-when-empty --tries=1').assertSuccessful();
        const [failed] = await FailedJobs.all();
        expect(failed.exception).toContain('flaky failed');

        await artisan('queue:failed').expectsOutputToContain(failed.uuid).expectsOutputToContain('database@default Tests\\Jobs\\Flaky').assertSuccessful();

        explode = false;
        await artisan(`queue:retry ${failed.uuid}`).expectsOutputToContain('Tests\\Jobs\\Flaky').assertSuccessful();
        expect(await FailedJobs.all()).toHaveLength(0);
        expect(await pending()).toBe(1);
        await artisan('queue:work --stop-when-empty').assertSuccessful();
        expect(await pending()).toBe(0);

        explode = true;
        await Queue.push(new Flaky());
        await artisan('queue:work --stop-when-empty').assertSuccessful();
        const [again] = await FailedJobs.all();
        await artisan(`queue:forget ${again.uuid}`).expectsOutputToContain('Failed job deleted successfully.').assertSuccessful();
        await artisan('queue:forget nope').expectsOutputToContain('No failed job matches the given ID [nope].').assertFailed();

        await Queue.push(new Flaky());
        await artisan('queue:work --stop-when-empty').assertSuccessful();
        await artisan('queue:flush').expectsOutputToContain('All failed jobs deleted successfully.').assertSuccessful();
        await artisan('queue:failed').expectsOutputToContain('No failed jobs found.').assertSuccessful();
    });

    it('queue:clear empties a queue', async () => {
        setConfig({ 'queue.default': 'database' });
        await Queue.push(new Flaky());
        await Queue.push(new Flaky());
        await artisan('queue:clear').expectsOutputToContain('Cleared 2 jobs from the [default] queue.').assertSuccessful();
        expect(await pending()).toBe(0);
    });
});

describe('schedule:run', () => {
    it('runs what is due now and reports unported commands', async () => {
        setConfig({ 'serveros.edition': 'cloud' });
        // The commands due run for real; security:cves reads CISA, NVD and EPSS, so every
        // request is faked (an empty 200) instead of reaching the network.
        Http.fake();
        // Every scheduled command is ported now, so backups:run-due (hourly, at :00) is taken
        // out for this check; updates:check-due runs at :23, so it is not due.
        travelTo('2026-12-08T10:00:00Z');
        const saved = commandModules.RunDueBackups;
        delete commandModules.RunDueBackups;
        let output: string;
        try {
            ({ output } = await artisan('schedule:run').assertSuccessful());
        } finally {
            commandModules.RunDueBackups = saved;
        }
        expect(await Cache.get(SCHEDULER_HEARTBEAT_KEY)).toBe(time());
        expect(output).toMatch(/scheduler-heartbeat \.+ exit 0/);
        expect(output).toMatch(/artisan backups:run-due \.+ not-ported/);
        expect(output).not.toContain('updates:check-due');
    });
});

describe('model:prune', () => {
    it('deletes what the model calls prunable', async () => {
        travelTo('2026-12-08T10:00:00Z');
        const workspace = await WorkspaceFactory.new().create();
        const post = (createdAt: unknown) =>
            ChatPost.query().create({ workspace_id: workspace.id, chat: 'telegram', destination: '1', event: 'down', subject: 's', state: 'sent', created_at: createdAt });
        await post(now().subDays(40));
        await post(now().subDays(31));
        const recent = await post(now().subDays(2));

        await artisan('model:prune', { '--model': ['App\\Models\\ChatPost'], '--pretend': true }).expectsOutputToContain('2 [App\\Models\\ChatPost] records will be pruned.');
        await artisan('model:prune', { '--model': ['App\\Models\\ChatPost'] }).expectsOutputToContain('2 records').assertSuccessful();
        expect((await ChatPost.query().get()).map((p) => p.id)).toEqual([recent.id]);
    });

    it('refuses a model that is not ported', async () => {
        await expect(artisan('model:prune', { '--model': ['App\\Models\\Nope'] })).rejects.toThrow('not ported');
    });
});
