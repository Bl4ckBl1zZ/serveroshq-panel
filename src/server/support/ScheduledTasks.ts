/**
 * App\Support\ScheduledTasks (app/Support/ScheduledTasks.php): a machine's cron
 * jobs and systemd timers, in words, with the service each one belongs to.
 */
import { Carbon } from '@/server/laravel/carbon';
import { strval } from '@/server/laravel/php';
import type { Machine } from '@/server/models/Machine';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { compareStrings } from '@/server/support/Machines/PackageUpdates';

type Bag = Record<string, unknown>;

export interface ScheduledTask {
    command: string;
    schedule: string;
    when: string | null;
    user: string | null;
    kind: string;
    source: string;
    description: string | null;
    nextRun: string | null;
    lastRun: string | null;
    service: { key: string; name: string } | null;
    ours: boolean;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const CALENDAR_DAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** A system crontab line that only runs a periodic folder, as Debian, Ubuntu and RHEL ship them. */
const RUN_PARTS = /^(?:test\s+-x\s+\/usr\/sbin\/anacron\s*\|\|\s*)?[({]?\s*(?:cd\s+\/\s*&&\s*)?run-parts\s+(?:--report\s+)?\/etc\/cron\.(?:hourly|daily|weekly|monthly)\/?\s*;?\s*[)}]?$/;

/** Scripts distro packages put in /etc/cron.{hourly,daily,weekly,monthly}. */
const SYSTEM_SCRIPTS = [
    '0anacron', '0yum-daily.cron', '0yum-hourly.cron', 'apache2', 'apport', 'apt-compat', 'aptitude', 'bsdmainutils',
    'cracklib-runtime', 'dpkg', 'exim4-base', 'fstrim', 'locate', 'logrotate', 'man-db', 'man-db.cron', 'mlocate',
    'passwd', 'plocate', 'popularity-contest', 'raid-check', 'rhsmd', 'standard', 'sysstat', 'tmpwatch',
    'ubuntu-advantage-tools', 'update-notifier-common',
];

/** Files distro packages put in /etc/cron.d, with what their lines run. */
const SYSTEM_CRON_D: Record<string, RegExp> = {
    anacron: /\banacron\b/,
    certbot: /\bcertbot\b/,
    e2scrub_all: /\be2scrub_all/,
    mdadm: /\/checkarray\b/,
    php: /\/usr\/lib\/php\/sessionclean\b/,
    'popularity-contest': /\bpopularity-contest\b/,
    'raid-check': /\braid-check\b/,
    sysstat: /\bsa[12]\b/,
};

/** Timers distro packages install. The daemon already leaves out systemd's own (systemd-*). */
const SYSTEM_TIMERS = [
    'anacron.timer', 'apport-autoreport.timer', 'apt-daily-upgrade.timer', 'apt-daily.timer', 'atop-rotate.timer',
    'certbot.timer', 'dnf-makecache.timer', 'dpkg-db-backup.timer', 'e2scrub_all.timer', 'exim4-base.timer',
    'fstrim.timer', 'fwupd-refresh.timer', 'google-oslogin-cache.timer', 'logrotate.timer', 'man-db.timer',
    'mdcheck_continue.timer', 'mdcheck_start.timer', 'mdmonitor-oneshot.timer', 'mlocate-updatedb.timer',
    'motd-news.timer', 'phpsessionclean.timer', 'plocate-updatedb.timer', 'raid-check.timer',
    'snap.certbot.renew.timer', 'snapd.snap-repair.timer', 'sysstat-collect.timer', 'sysstat-rotate.timer',
    'sysstat-summary.timer', 'ua-timer.timer', 'unbound-anchor.timer', 'update-notifier-download.timer',
    'update-notifier-motd.timer', 'xfs_scrub_all.timer',
];

function values(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return value !== null && typeof value === 'object' ? Object.values(value) : [];
}

const ctypeDigit = (s: string): boolean => /^\d+$/.test(s);

/** PHP preg_quote($s, '/') for building a JS RegExp. */
function quote(s: string): string {
    return s.replace(/[.\\+*?[^\]$(){}=!<>|:\-#/]/g, '\\$&');
}

/** PHP trim()'s default characters. */
function phpTrim(s: string): string {
    return s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

function ucfirst(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1);
}

function joinAnd(list: string[]): string {
    return list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

export class ScheduledTasks {
    static async for(machine: Machine): Promise<ScheduledTask[]> {
        const services = (await AppReleases.visible(machine)).filter((s) => typeof s.key === 'string');
        const rows: ScheduledTask[] = [];

        for (const task of values((machine.inventory as Bag | null)?.scheduled ?? [])) {
            if (task === null || typeof task !== 'object') continue;
            const t = task as Bag;
            if (typeof t.command !== 'string' || typeof t.schedule !== 'string') continue;
            const timer = (t.source ?? '') === 'systemd-timer';
            const schedule = phpTrim(t.schedule);
            const known = !(timer && schedule.endsWith('.timer'));
            const service = ScheduledTasks.serviceFor(t, services);

            rows.push({
                command: t.command,
                schedule,
                when: known ? (timer ? ScheduledTasks.describeTimer(schedule) : ScheduledTasks.describeCron(schedule)) : null,
                user: typeof t.user === 'string' ? t.user : null,
                kind: timer ? 'timer' : 'cron',
                source: timer ? strval(t.unit ?? schedule) : strval(t.source ?? ''),
                description: typeof t.description === 'string' ? t.description : null,
                nextRun: ScheduledTasks.time(t.next_run ?? null),
                lastRun: ScheduledTasks.time(t.last_run ?? null),
                service: service === null ? null : { key: strval(service.key), name: ServiceLabels.display(machine, service) },
                ours: t.command.includes('serverosd') || strval(t.source ?? '').includes('serveros'),
            });
        }

        rows.sort((a, b) => compareStrings(a.kind, b.kind) || compareStrings(a.command, b.command));

        return rows;
    }

    /**
     * Whether the machine's OS or one of its packages put the task there,
     * so any machine has its own: a system crontab line that only runs a
     * periodic folder, a script a package put in one of those folders or
     * in /etc/cron.d, or a timer a package installs. A task that isn't
     * known to be one of these counts as someone's own.
     */
    static fromSystem(task: Pick<ScheduledTask, 'kind' | 'source' | 'command' | 'user'>): boolean {
        if (task.kind === 'timer') return SYSTEM_TIMERS.includes(task.source);
        if (task.user !== 'root') return false;

        const source = task.source;
        const command = phpTrim(task.command);
        const cronD = source.startsWith('/etc/cron.d/') ? source.slice('/etc/cron.d/'.length) : null;
        if ((source === '/etc/crontab' || cronD !== null) && RUN_PARTS.test(command)) return true;
        if (/^\/etc\/cron\.(hourly|daily|weekly|monthly)$/.test(source)) {
            const name = command.slice(command.lastIndexOf('/') + 1);

            return command === `${source}/${name}` && SYSTEM_SCRIPTS.includes(name);
        }

        return cronD !== null && Object.hasOwn(SYSTEM_CRON_D, cronD) && SYSTEM_CRON_D[cronD].test(command);
    }

    static describeCron(schedule: string): string | null {
        const named: Record<string, string> = {
            '@reboot': 'when the machine starts', '@yearly': 'every year', '@annually': 'every year',
            '@monthly': 'every month', '@weekly': 'every week', '@daily': 'every day', '@midnight': 'every day at 00:00',
            '@hourly': 'every hour',
        };
        const lower = schedule.toLowerCase();
        if (Object.hasOwn(named, lower)) return named[lower];

        const fields = phpTrim(schedule).split(/\s+/);
        if (fields.length !== 5) return null;
        const [minute, hour, day, month, weekday] = fields;
        if (month !== '*') return null;

        if (hour === '*' && day === '*' && weekday === '*') {
            if (minute === '*') return 'every minute';
            const m = /^\*\/(\d+)$/.exec(minute);
            if (m) return Number.parseInt(m[1], 10) === 1 ? 'every minute' : `every ${m[1]} minutes`;
            if (ctypeDigit(minute)) return `every hour at :${minute.padStart(2, '0')}`;

            return null;
        }

        if (!ctypeDigit(minute)) return null;
        const every = /^\*\/(\d+)$/.exec(hour);
        if (every && day === '*' && weekday === '*') return `every ${every[1]} hours at :${minute.padStart(2, '0')}`;

        const times = ScheduledTasks.times(hour, minute);
        if (times === null) return null;
        if (day === '*' && weekday === '*') return `every day at ${times}`;
        if (day === '*') {
            const days = ScheduledTasks.weekdays(weekday);

            return days === null ? null : `every ${days} at ${times}`;
        }
        if (weekday === '*' && ctypeDigit(day)) return `every month on the ${ScheduledTasks.ordinal(Number.parseInt(day, 10))} at ${times}`;

        return null;
    }

    static describeTimer(schedule: string): string | null {
        const parts: string[] = [];
        for (const rule of schedule
            .split(';')
            .map(phpTrim)
            .filter((r) => r !== '' && r !== '0')) {
            const words = ScheduledTasks.describeTimerRule(rule);
            if (words === null) return null;
            parts.push(words);
        }

        return parts.length === 0 ? null : [...new Set(parts)].join(' and ');
    }

    private static describeTimerRule(rule: string): string | null {
        let m = /^On(Boot|Startup|UnitActive|UnitInactive|Active)Sec=(.+)$/.exec(rule);
        if (m) {
            const span = ScheduledTasks.span(m[2]);
            if (span === null) return null;

            return m[1] === 'Boot' || m[1] === 'Startup' ? `${span} after the machine starts` : `every ${span}`;
        }

        const named: Record<string, string> = {
            minutely: 'every minute', hourly: 'every hour', daily: 'every day', weekly: 'every week', monthly: 'every month', yearly: 'every year', annually: 'every year',
        };
        if (Object.hasOwn(named, rule.toLowerCase())) return named[rule.toLowerCase()];

        m = /^(?:([A-Za-z]{3}(?:[.,][A-Za-z]{3})*(?:\.\.[A-Za-z]{3})?)\s+)?\*-\*-\*\s+([\d,]+):(\d{2})(?::\d{2})?$/.exec(rule);
        if (!m) return null;
        const times = ScheduledTasks.times(m[2], m[3]);
        if (times === null) return null;
        const dayPart = m[1] ?? '';
        if (dayPart === '') return `every day at ${times}`;

        const day = (d: string): string => {
            const n = CALENDAR_DAYS[ucfirst(d.toLowerCase())];
            return n === undefined ? 'x' : String(n);
        };
        const days = dayPart.includes('..')
            ? ScheduledTasks.weekdays(dayPart.split('..').map(day).join('-'))
            : ScheduledTasks.weekdays(dayPart.split(/[.,]/).map(day).join(','));

        return days === null ? null : `every ${days} at ${times}`;
    }

    private static times(hours: string, minute: string): string | null {
        const list = hours.split(',');
        for (const hour of list) {
            if (!ctypeDigit(hour) || Number.parseInt(hour, 10) > 23) return null;
        }
        if (!ctypeDigit(minute) || Number.parseInt(minute, 10) > 59) return null;
        const pad = (n: string) => String(Number.parseInt(n, 10)).padStart(2, '0');

        return joinAnd(list.map((h) => `${pad(h)}:${pad(minute)}`));
    }

    private static weekdays(field: string): string | null {
        if (field === '1-5' || field === 'Mon-Fri') return 'weekday';
        const days: number[] = [];
        for (const part of field.split(',')) {
            const m = /^(\d)-(\d)$/.exec(part);
            if (m) {
                const from = Number(m[1]);
                const to = Number(m[2]);
                // PHP range() counts down when the start is above the end.
                const step = from <= to ? 1 : -1;
                for (let d = from; step > 0 ? d <= to : d >= to; d += step) days.push(d % 7);
            } else if (ctypeDigit(part) && Number.parseInt(part, 10) <= 7) {
                days.push(Number.parseInt(part, 10) % 7);
            } else {
                return null;
            }
        }

        return joinAnd([...new Set(days)].map((d) => WEEKDAYS[d]));
    }

    private static span(span: string): string | null {
        const words: string[] = [];
        for (const part of phpTrim(span).split(/\s+/)) {
            const m = /^(\d+)(us|ms|s|sec|m|min|h|hr|d|w|month|y)?$/.exec(part);
            if (!m) return null;
            const n = Number.parseInt(m[1], 10);
            const units: Record<string, string> = { us: 'microsecond', ms: 'millisecond', min: 'minute', m: 'minute', h: 'hour', hr: 'hour', d: 'day', w: 'week', month: 'month', y: 'year' };
            const unit = units[m[2] ?? 's'] ?? 'second';
            words.push(n === 1 ? unit : `${n} ${unit}s`);
        }

        return words.length === 0 ? null : words.join(' ');
    }

    private static ordinal(n: number): string {
        const suffix = [11, 12, 13].includes(n % 100) ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');

        return `${n}${suffix}`;
    }

    private static time(value: unknown): string | null {
        if (typeof value !== 'string' || phpTrim(value) === '') return null;
        try {
            return Carbon.parse(value).toIso8601String();
        } catch {
            return null;
        }
    }

    private static serviceFor(task: Bag, services: Bag[]): Bag | null {
        const command = strval(task.command);

        if ((task.source ?? '') === 'systemd-timer') {
            return services.find((service) => service.key === `systemd:${command}`) ?? null;
        }

        for (const service of services) {
            const name = strval(service.name ?? '');
            if (strval(service.key).startsWith('docker:') && Buffer.byteLength(name) >= 3 && new RegExp(`(^|[\\s"'=])${quote(name)}($|[\\s"'])`).test(command)) {
                return service;
            }
        }
        for (const service of services) {
            const dir = strval(service.working_dir ?? '').replace(/\/+$/, '');
            if (Buffer.byteLength(dir) > 1 && new RegExp(`(^|[\\s"'=])${quote(dir)}($|[\\s"'/])`).test(command)) {
                return service;
            }
        }

        return null;
    }
}
