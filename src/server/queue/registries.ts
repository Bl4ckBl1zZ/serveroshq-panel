/**
 * Loads every class registry a queued payload can name (jobs, queued mail, queued
 * notifications), so any process can restore any job. Imported lazily by the
 * CallQueuedHandler and queue:work.
 */
import '@/server/jobs';
import '@/server/mail';
import '@/server/notifications';
