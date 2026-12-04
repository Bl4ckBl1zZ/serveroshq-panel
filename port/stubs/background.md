# Background work: what differs

Queue, jobs, worker, console + scheduler, events, mail, notifications, Log.
Code: `next/src/server/{queue,jobs,console,events,listeners,mail,notifications,log}`,
`next/worker`. Tests: `next/tests/Unit/{Queue,Console,Events,Mail,Notifications,Log}`,
`next/tests/Feature/{MailFailover,BrandMail}.test.ts`, `next/tests/Redis` (real Redis).

Every app command (47 + the `inspire` closure), job (18), listener and notification is
ported. Nothing here is an open runtime gap; see `port/STUBS.md` for the list.

## Seams

- Exception reporting: `report(e)` runs reporters added with `reportUsing()`; async ones are
  tracked and `await settleReports()` waits for them. mail/index.ts adds bootstrap/app.php's
  TransportException -> `MailHealth.record` reporter; Sentry adds its own when started.
- After-response work (`dispatchAfterResponse`, `defer()`, the `deferred` queue) runs on the
  HTTP kernel's `onRequestHandled` hook; outside a request it runs at once.
- `setInstallPingSchedule()` and `setPasswordTokenCreator()` let a port replace the defaults;
  the defaults work (the password broker makes the token).

## Commands

Framework commands: `queue:work`, `queue:failed`, `queue:retry`, `queue:forget`,
`queue:flush`, `queue:clear`, `queue:restart`, `schedule:run`, `schedule:work`,
`schedule:list`, `model:prune`, `migrate`, `migrate:rollback`, `migrate:status`,
`migrate:fresh`, `migrate:reset`, `optimize`, `optimize:clear`, `config:clear`,
`cache:clear`, `storage:link`, `pulse:check`, `list`. `optimize` and the `*:clear` ones only
clear what the port caches (the cache store for `cache:clear`); there are no compiled config
or route files.

## Scheduler

All entries of routes/console.php are defined and equal port/manifest/schedule.json (cloud
32, self-hosted 36). Differences:
- Commands run in the worker process through the kernel (Laravel spawns `php artisan ...`);
  `runInBackground` means "don't wait for it".
- Sub-minute events run once per 30 s slot of a due minute, like Laravel's repeatSeconds;
  the worker ticks every second.
- `evenInMaintenanceMode`, `sendOutputTo`, `emailOutputTo`, `onSuccess`: no entry uses them.

## Queue

- Connections: `sync`, `database`, `redis` (Laravel's keys and Lua scripts), `deferred`,
  `background` (runs after the response in this process; PHP starts another process),
  `null`, `failover`. `sqs` and `beanstalkd` need packages the app doesn't install; they
  throw saying so.
- Payloads are JSON (`data.properties` holds the serialized job), not PHP `serialize()`. A
  job queued by the PHP app fails into `failed_jobs` (tested on Redis): drain the queue when
  switching.
- `queue:restart` writes `illuminate:queue:restart` to the default cache store; a running
  worker stops after its current job (`npm run worker` then exits so the supervisor starts it).
- Job timeouts: the worker stops waiting after `timeout` seconds, releases or fails the job
  (TimeoutExceededException) and then exits with code 1, as PHP's worker kills itself. Node
  can't stop the job's promise; it ends with the process.
- Renames (JS can't have a property and a method of one name): `$delay` -> `delaySeconds`,
  `$afterCommit` -> `dispatchAfterCommit`, `ShouldQueue` -> `static shouldQueue = true`,
  `ShouldBeUnique` -> `static shouldBeUnique = true`. `Bus.fake()` is `Queue.fake()`.
- Not used by the app (grep over `app/`): batches, chains, job middleware, `queue:monitor`,
  `queue:prune-*`.

## Mail

- Transports: `log`, `array`, `smtp` (nodemailer), `resend`, `sendmail` (`-bs` speaks SMTP
  on the command's stdio, `-t` pipes the message, as Symfony), `failover`, `roundrobin`,
  plus `Mail.extend`. `ses`, `postmark` and `mailgun` need Symfony bridges or the AWS SDK,
  which the app doesn't install; they throw saying so, as PHP fails too.
- `notifications::email` renders with the app's markdown layout (resources/views/vendor/mail)
  and the `serveros` theme, inlined like CssToInlineStyles. The text part matches Laravel
  byte for byte; the HTML has the same elements, text and styles (PHP re-serializes the DOM,
  so whitespace and entity spelling differ). Fixture: `port/oracle/probes/notification_mail.php`.
- The `-text` brand views output plain text; Blade escapes `{{ }}` even there, so PHP sends
  `&amp;` in some plain-text mail and the port doesn't.
- Renames: Mailable recipients in `recipients.{to,cc,bcc,replyTo,from}`, subject in
  `mailSubject`, `$mailer` -> `mailerName`, `$delay` -> `delaySeconds`;
  `content()`/`headers()`/`attachments()` may be async.

## Notifications

- Channels: `mail` (MailMessage or a Mailable). `database` throws (no notification uses it
  and there is no `notifications` table). Other channels via `Notification.extend`.
- MailMessage properties are `<name>Value` (`subjectValue`, `greetingValue`, ...);
  `introLines`, `outroLines`, `actionText`, `actionUrl`, `viewData`, `level` keep their names.

## Log

Channels follow config/logging.php with Monolog's handlers: `stack` (each channel keeps its
level), `single`, `daily` / `monthly` (RotatingFileHandler, keeps `max_files`), `monolog`
with StreamHandler (stderr, stdout or a path), SyslogUdpHandler (papertrail) or NullHandler,
`slack` (webhook, SlackRecord's payload), `syslog` (through `logger(1)`, ident from the app
name), `errorlog` (stderr), `sentry` and `sentry_logs` (the Sentry SDK when started). Line
format is Monolog's. `Log.spy()` + `shouldHaveReceived(...)` stand in for `Log::spy()`.
