/**
 * resetBackgroundFakes(): what the harness calls between tests.
 */
import { describe, expect, it } from 'vitest';
import { Artisan } from '@/server/console/kernel';
import { workerSignals } from '@/server/console/framework';
import { Event } from '@/server/events';
import { Mail } from '@/server/mail';
import { Notification } from '@/server/notifications';
import { Queue } from '@/server/queue';
import { QueueEvents } from '@/server/queue/QueueJob';
import { resetBackgroundFakes } from '@/server/queue/testing';

describe('resetBackgroundFakes', () => {
    it('drops fakes, worker listeners, closure commands and the stop flag', async () => {
        Queue.fake();
        Mail.fake();
        Notification.fake();
        Event.fake();
        QueueEvents.on('failed', () => undefined);
        Artisan.command('test:temp', () => 0);
        workerSignals.stopping = true;

        resetBackgroundFakes();

        expect(() => Queue.assertNothingPushed()).toThrow('Queue is not faked');
        expect(() => Mail.assertNothingSent()).toThrow('Mail is not faked');
        expect(() => Notification.assertNothingSent()).toThrow('Notifications are not faked');
        expect(() => Event.assertNothingDispatched()).toThrow('Events are not faked');
        expect(QueueEvents.listeners.size).toBe(0);
        expect(Artisan.has('test:temp')).toBe(false);
        expect(Artisan.has('inspire')).toBe(true);
        expect(workerSignals.stopping).toBe(false);
    });
});
