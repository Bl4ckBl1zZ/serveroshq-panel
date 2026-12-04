/**
 * Between tests: put the background layer back to how a fresh process has it.
 *
 *   registerHarnessReset(resetBackgroundFakes);   // tests/harness, once
 *
 * - forgets the Queue, Bus, Mail, Notification, Event and Log facades (fakes included),
 *   so the next test builds real ones from its config;
 * - clears the worker's QueueEvents listeners;
 * - drops closure commands added with Artisan.command() and Artisan.output();
 * - forgets which unported listeners / scheduled commands were already warned about;
 * - clears workerSignals.stopping.
 *
 * Kept on purpose (boot wiring, set once by other layers): setInstallPingSchedule(),
 * setPasswordTokenCreator(), MailViews.register(), registerPhpClass() registrations.
 */
import { app } from '@/server/laravel/container';
import { Artisan } from '@/server/console/kernel';
import { workerSignals } from '@/server/console/framework';
import { resetScheduleWarnings } from '@/server/console/schedule';
import { resetListenerWarnings } from '@/server/events/Dispatcher';
import { QueueEvents } from './QueueJob';

export const BACKGROUND_KEYS = ['queue', 'bus', 'mail.manager', 'notifications', 'events', 'log'] as const;

export function resetBackgroundFakes(): void {
    for (const key of BACKGROUND_KEYS) app.forgetInstance(key);
    QueueEvents.listeners.clear();
    Artisan.reset();
    resetListenerWarnings();
    resetScheduleWarnings();
    workerSignals.stopping = false;
}
