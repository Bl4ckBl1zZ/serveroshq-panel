/**
 * App\Support\Activity\ActivityLine (app/Support/Activity/ActivityLine.php): how an
 * Activity entry reads ("Ada restarted shop on db-1"), its actor, and the plain sentence.
 *
 *   const line = ActivityLine.describe(entry, true);   // { verb, subject, after, detail, mono, tone, leads }
 *   await ActivityLine.actor(entry);                     // { name, email, avatar, support } | null
 *   await ActivityLine.sentence(entry);                  // 'Ada restarted shop on db-1'
 */
import { __, transChoice, type Replace } from '@/server/laravel/translator';
import { Carbon } from '@/server/laravel/carbon';
import { boolval, intval, floatval, rtrim, strval, trim } from '@/server/laravel/php';
import { isNumeric } from '@/server/laravel/validation/support';
import type { Activity } from '@/server/models/Activity';
import type { ImpersonationSession } from '@/server/models/ImpersonationSession';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Platform } from '@/server/support/Imports/Platform';
import { RailwaySize } from '@/server/support/Integrations/Railway/RailwaySize';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';

export type Tone = 'neutral' | 'warn' | 'bad' | 'good';

export interface Line {
    verb: string;
    subject: string | null;
    after: string | null;
    detail: string | null;
    mono: boolean;
    tone: Tone;
    leads: boolean;
}

export interface Actor {
    name: string;
    email: string | null;
    avatar: string | null;
    support: boolean;
}

/** isset($meta[...]): every key there and not null. */
function isset(meta: Record<string, unknown>, ...keys: string[]): boolean {
    return keys.every((k) => meta[k] !== undefined && meta[k] !== null);
}

/** array_filter(): drop PHP-falsy values. */
function filled(values: unknown[]): string[] {
    return values.filter((v) => boolval(v)).map((v) => strval(v));
}

/** `$text ?: null`. */
function orNull(text: string): string | null {
    return boolval(text) ? text : null;
}

/** number_format($n) for integers: thousands with commas. */
function numberFormat(n: number, decimals = 0): string {
    const sign = n < 0 ? '-' : '';
    const fixed = (Math.round(Math.abs(n) * 10 ** decimals) / 10 ** decimals).toFixed(decimals);
    const [whole, fraction] = fixed.split('.');
    return sign + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction !== undefined ? '.' + fraction : '');
}

const LEADS = [
    'machine.offline', 'machine.online', 'machine.disk_full', 'monitor.down', 'monitor.up', 'backup.failed', 'backup.restore_failed', 'machine.connect',
    'service.down', 'service.up', 'service.crash_loop', 'workflow.run', 'workflow.failed', 'workflow.skipped', 'workflow.expire', 'app.push_skipped',
    'app.push_replaced', 'app.schedule_skipped', 'fix.done', 'fix.failed', 'mcp.revoke', 'domain.active', 'machine.daemon_updated', 'daemon.update_waiting', 'panel.updated',
    'panel.update_failed', 'panel.certificate_expiring', 'panel.gateway_certificate_expiring', 'panel.gateway_unreachable', 'panel.gateway_certificate_mismatch',
    'email_domain.unverified', 'cloud.suspend', 'cloud.resume', 'cloud.end', 'cloud.throttle',
    'machine.ssh_access.failed', 'machine.ssh_access.end',
];

/**
 * A backup schedule's change, already translated, with how many the
 * machine now keeps when that changed too.
 */
function keeping(t: (text: string, values?: Replace) => string, meta: Record<string, unknown>, change: string | null): string | null {
    if (!isNumeric(meta.keep ?? null)) return change;
    const kept = t('keeping the last :count', { count: String(intval(meta.keep)) });

    return change === null ? kept : t(':change, :keeping', { change, keeping: kept });
}

// AppNodes.TRIGGER, DeployHooks.GENERIC and DeployOnPush.TRIGGER, as text: the activity log
// doesn't load the deploy code for them.
const COPY_TRIGGER = 'scale-node';
const HOOK_TRIGGER = 'hook';
const PUSH_TRIGGER = 'push';

/**
 * A deploy a push started, already translated, or null. A push to a GitHub or GitLab
 * repository, or an image pushed to Docker Hub, is saved as one trigger, so it doesn't name where.
 */
function pushCause(trigger: unknown, t: (text: string, values?: Replace) => string): string | null {
    if (typeof trigger !== 'string') return null;
    if (trigger === PUSH_TRIGGER) return t('after a push to its repository');
    if (trigger === HOOK_TRIGGER) return t('from its deploy hook');
    if (trigger.startsWith(HOOK_TRIGGER + ':')) {
        const key = trigger.slice(HOOK_TRIGGER.length + 1);
        const name = ({ github: 'GitHub', gitlab: 'GitLab', gitea: 'Gitea', bitbucket: 'Bitbucket' } as Record<string, string>)[key] ?? key;

        return t('from a :provider push to its deploy hook', { provider: name });
    }

    return null;
}

/** What started a deploy (a job's `trigger`), already translated. Null for a person, whose name the entry has already. */
function deployCause(trigger: unknown, t: (text: string, values?: Replace) => string): string | null {
    if (typeof trigger !== 'string' || trigger === '') return null;
    const push = pushCause(trigger, t);
    if (push !== null) return push;
    if (trigger === COPY_TRIGGER) return t('as a copy kept in step with its app');
    if (trigger.startsWith('import:')) return t('while moving it from another panel');

    return t('after :trigger', { trigger: trigger.replace(/[._\-:]/g, ' ') });
}

/** A value that should be a list, as text. */
function listOf(value: unknown): string[] {
    return (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).map(strval);
}

/**
 * Names for a line or a spreadsheet cell: the first few, then how many more, so an app with a
 * lot of references doesn't make a line of them.
 */
function someNames(value: unknown, t: (text: string, values?: Replace) => string, show = 5): string {
    const names = listOf(value);
    if (names.length <= show) return names.join(', ');

    return t(':names and :count more', { names: names.slice(0, show).join(', '), count: names.length - show });
}

function billed(meta: Record<string, unknown>): string | null {
    if (meta.interval === 'monthly') return '(billed monthly)';
    if (meta.interval === 'annual') return '(billed yearly)';
    return null;
}

export const ActivityLine = {
    describe(a: Activity, details: boolean): Line {
        const meta = (a.meta ?? {}) as Record<string, unknown>;
        const out: Line = { verb: a.action, subject: a.subject, after: null, detail: null, mono: false, tone: 'neutral', leads: false };
        const t = (text: string, values: Replace = {}): string => __(text, values);
        const set = (verb: string, after: string | null = null, tone: Tone = 'neutral'): void => {
            out.verb = t(verb);
            out.after = after === null ? null : t(after);
            out.tone = tone;
        };
        const has = (...keys: string[]) => isset(meta, ...keys);
        const s = (key: string, fallback: unknown = ''): string => strval(meta[key] ?? fallback);
        const i = (key: string, fallback = 0): number => intval(meta[key] ?? fallback);
        const b = (key: string): boolean => boolval(meta[key] ?? false);
        const was = (key: string, value: unknown): boolean => (meta[key] ?? null) === value;
        const paren = (key: string): string | null => (has(key) ? t('(:image)', { image: s(key) }) : null);
        const provider = (): string | null => (has('provider') ? t('(:provider)', { provider: s('provider') }) : null);
        const wasName = (): string | null => (has('from') ? t('(was :name)', { name: s('from') }) : null);
        const elsewhere = (): string =>
            Array.isArray(meta.nodes) && meta.nodes.length > 0 ? ', ' + t('also on :machines', { machines: (meta.nodes as unknown[]).map(strval).join(', ') }) : '';
        const at = (value: unknown): string => Carbon.parse(strval(value)).format('j M, H:i') + ' UTC';
        const duration = (seconds: number): string => MonitorAlerts.duration(seconds);

        switch (a.action) {
            case 'service.deploy': {
                const after = has('upload') ? t('from :file', { file: s('upload') }) : pushCause(meta.trigger ?? null, t);
                set(b('retry') ? 'deployed again' : b('no_cache') ? 'rebuilt from scratch' : 'deployed', after);
                break;
            }
            case 'service.rollback':
                set('rolled back', orNull(trim((has('commit') && meta.commit !== '' ? t('to :commit', { commit: s('commit') }) : '') + (b('data') ? t(', with its data') : ''))), 'warn');
                break;
            case 'service.start': set('started'); break;
            case 'service.stop': set('stopped', null, 'warn'); break;
            case 'service.restart': set('restarted'); break;
            case 'service.reload': set('reloaded'); break;
            case 'service.adopt': set('adopted'); break;
            case 'service.repair': set('repaired'); break;
            case 'service.image_update': set('updated the image of', paren('image')); break;
            case 'service.clone':
                set('cloned', has('as') ? t(b('data') ? 'as :name, with its data' : 'as :name', { name: s('as') }) : null);
                break;
            case 'service.hide': set('hid', 'from the panel'); break;
            case 'service.unhide': set('showed', 'in the panel again'); break;
            case 'service.logs_delete':
                set(
                    a.subject ? 'deleted log lines from' : 'deleted log lines',
                    orNull(trim(filled([
                        t(i('count') === 1 ? ':count line' : ':count lines', { count: numberFormat(i('count')) }),
                        has('selected') ? t('picked one by one') : null,
                        has('service') ? s('service') : null,
                        meta.level === 'error' ? t('errors') : meta.level === 'warn' ? t('warnings and errors') : null,
                        has('range') ? t('the last :range', { range: s('range') }) : null,
                        b('search') ? t('matching a search') : null,
                    ]).join(', '))),
                    'warn',
                );
                break;
            case 'service.logs_mute': set('stopped keeping logs from'); break;
            case 'service.logs_unmute': set('started keeping logs from'); break;
            case 'service.rename': set('renamed a service to', wasName()); break;
            case 'service.remove': set('removed', b('deleted_data') ? 'and deleted its data' : null, 'bad'); break;
            case 'console.command':
                if (meta.write === true) set('ran a query that can change data in', null, 'warn');
                // Read-only mode guards against mistakes; the query box can still lift it.
                else if (meta.write === false) set('ran a query in', '(read-only mode)');
                else set('ran a command in');
                break;
            case 'file.write': set('saved'); break;
            case 'file.delete': set('deleted', null, 'warn'); break;
            case 'machine.connect': set('connected'); break;
            case 'machine.update': {
                const list = (key: string): string[] => {
                    const raw = meta[key] ?? [];
                    return (Array.isArray(raw) ? raw : raw !== null && typeof raw === 'object' ? Object.values(raw as object) : [raw]).map(strval).slice(0, 6);
                };
                set(
                    has('packages')
                        ? t(meta.packages === 1 ? 'installed :count update on' : 'installed :count updates on', { count: s('packages') })
                        : boolval(meta.security_only ?? false)
                          ? 'installed security updates on'
                          : 'installed updates on',
                    has('protected') ? t('including updates that may restart :services', { services: list('protected').join(', ') }) : null,
                    has('protected') ? 'warn' : 'neutral',
                );
                break;
            }
            case 'machine.protect_services': {
                const raw = meta.services ?? [];
                const list = (Array.isArray(raw) ? raw : raw !== null && typeof raw === 'object' ? Object.values(raw as object) : [raw]).map(strval).slice(0, 6);
                set('changed the protected services on', list.length === 0 ? t('none now') : list.join(', '));
                break;
            }
            case 'machine.packages_add': {
                const raw = meta.packages ?? [];
                const list = (Array.isArray(raw) ? raw : typeof raw === 'object' ? Object.values(raw as object) : [raw]).map(strval).slice(0, 6);
                set(t('installed :packages on', { packages: list.join(', ') }), null, 'warn');
                break;
            }
            case 'machine.reboot': set('restarted', null, 'warn'); break;
            case 'machine.docker_install': set('installed Docker on'); break;
            case 'machine.docker_prune':
                set(
                    'cleaned up Docker on',
                    orNull(trim(filled([
                        i('images') > 0 ? t(i('images') === 1 ? '1 image' : ':count images', { count: s('images') }) : null,
                        i('volumes') > 0 ? t(i('volumes') === 1 ? '1 volume' : ':count volumes', { count: s('volumes') }) : null,
                        b('build_cache') ? t('the build cache') : null,
                    ]).join(', '))),
                    'warn',
                );
                break;
            case 'machine.restart_services': {
                const raw = meta.services ?? [];
                const list = (Array.isArray(raw) ? raw : raw !== null && typeof raw === 'object' ? Object.values(raw as object) : [raw]).map(strval).slice(0, 6);
                set(t('restarted :services on', { services: list.join(', ') }), null, 'warn');
                break;
            }
            case 'machine.firewall':
                set(t(was('action', 'open') ? 'opened port :port on' : 'closed port :port on', { port: s('port') }), null, was('action', 'open') ? 'warn' : 'neutral');
                break;
            case 'machine.traffic': set(meta.enabled === true ? 'started counting site traffic on' : 'stopped counting site traffic on'); break;
            case 'machine.traffic_timing': set(t('added response times to :site’s access log on', { site: s('site') }), null, 'warn'); break;
            case 'machine.traffic_logging':
                if (was('action', 'remove')) set(t('took ServerOS’s log out of :site’s config on', { site: s('site') }), null, 'warn');
                else set(t('started logging :site on', { site: s('site') }), null, 'warn');
                break;
            case 'machine.traffic_file':
                set(t(was('action', 'remove') ? 'stopped counting the log file :name on' : 'started counting the log file :name on', { name: s('name') }));
                break;
            case 'machine.tunnel': set(was('action', 'up') ? 'put a Cloudflare Tunnel on' : 'took the Cloudflare Tunnel off', null, 'warn'); break;
            case 'machine.tailnet_join': set('started putting', has('tailnet') ? t('on the :tailnet tailnet', { tailnet: s('tailnet') }) : t('on the tailnet')); break;
            case 'machine.tailnet_key': set('made a one-off Tailscale key for', has('tailnet') ? t('to join :tailnet by hand', { tailnet: s('tailnet') }) : null); break;
            case 'machine.tailnet_leave': set('took', has('tailnet') ? t('off the :tailnet tailnet', { tailnet: s('tailnet') }) : t('off the tailnet'), 'warn'); break;
            case 'machine.ssh_access.give':
                set(
                    'gave SSH access to',
                    orNull(trim(filled([
                        has('login') ? t('as :login', { login: s('login') }) : null,
                        has('expires') ? t('until :date', { date: s('expires') }) : null,
                        b('waiting_key') ? t('waiting for their key') : null,
                    ]).join(', '))),
                    'warn',
                );
                break;
            case 'machine.ssh_access.request': set('asked for SSH access to', has('login') ? t('as :login', { login: s('login') }) : null); break;
            case 'machine.ssh_access.key': set('added their SSH key to'); break;
            case 'machine.ssh_access.withdraw': set('withdrew their request for SSH access to'); break;
            case 'machine.ssh_access.approve': set('approved SSH access for', has('login') ? t('as :login', { login: s('login') }) : null, 'warn'); break;
            case 'machine.ssh_access.decline': set('turned down SSH access for'); break;
            case 'machine.ssh_access.retry': set('tried again to give SSH access to'); break;
            case 'machine.ssh_access.revoke': set('removed SSH access for'); break;
            case 'machine.ssh_access.revoke_all':
                set('removed everyone’s SSH access to', has('count') ? t(i('count') === 1 ? '(1 person)' : '(:count people)', { count: s('count') }) : null, 'warn');
                break;
            case 'machine.ssh_access.failed': set('didn’t get SSH access', null, 'bad'); break;
            case 'machine.ssh_access.end': set('lost SSH access'); break;
            case 'machine.remove': set('removed the machine', null, 'bad'); break;
            case 'machine.file': set('downloaded the machine file of'); break;
            // A move of the whole machine, or of only its apps.
            case 'machine.move_start': set(meta.mode === 'machine' ? 'started moving' : 'started moving the apps of', has('to') ? t('to :name', { name: s('to') }) : null); break;
            case 'machine.move_switch': set(meta.mode === 'machine' ? 'switched over' : 'switched over the apps of', has('to') ? t('to :name', { name: s('to') }) : null, 'warn'); break;
            case 'machine.move_rollback': set('rolled back the move of', has('to') ? t('from :name', { name: s('to') }) : null, 'warn'); break;
            case 'machine.move_finish': set(meta.mode === 'machine' ? 'finished moving' : 'finished moving the apps of', has('to') ? t('to :name', { name: s('to') }) : null, 'good'); break;
            case 'machine.move_cancel': set('cancelled the move of', has('to') ? t('to :name', { name: s('to') }) : null); break;
            case 'machine.move_retry': set('tried the move of', has('to') ? t('to :name again', { name: s('to') }) : null); break;
            case 'machine.readme_write': set('asked ServerOS to write the readme again for'); break;
            case 'machine.server_create':
                set(
                    'made the server',
                    orNull(trim(filled([
                        has('provider') ? t('at :provider', { provider: s('provider') }) : null,
                        has('type', 'location') ? t('(:type in :location)', { type: s('type'), location: s('location') }) : null,
                    ]).join(' '))),
                );
                break;
            case 'machine.server_resize':
                set('started resizing', has('to') ? t(has('from') ? 'from :from to :to' : 'to :to', { from: s('from'), to: s('to') }) : null, 'warn');
                break;
            case 'machine.server_reboot': set('restarted', has('provider') ? t('through :provider', { provider: s('provider') }) : null, 'warn'); break;
            case 'machine.server_power_cycle': set('power cycled', has('provider') ? t('through :provider', { provider: s('provider') }) : null, 'warn'); break;
            case 'machine.server_delete':
                set(
                    'deleted the server of',
                    has('provider') ? t(b('kept') ? 'at :provider, and kept the machine' : 'at :provider, and removed the machine', { provider: s('provider') }) : null,
                    'bad',
                );
                break;
            case 'machine.snapshot_create': set('took a snapshot of', has('name') ? t('(:name)', { name: s('name') }) : null); break;
            case 'machine.snapshot_delete': set('deleted a snapshot of', has('name') ? t('(:name)', { name: s('name') }) : null, 'warn'); break;
            case 'machine.data_clear': {
                const keys = Object.keys(meta).filter((k) => ['logs', 'metrics', 'services'].includes(k));
                const only = keys.length === 1 ? keys[0] : null;
                const verb =
                    only === 'logs'
                        ? has('skipped_services')
                            ? t(i('skipped_services') === 1 ? 'deleted logs from 1 skipped service on' : 'deleted logs from :count skipped services on', { count: s('skipped_services') })
                            : 'cleared logs on'
                        : only === 'metrics'
                          ? 'cleared usage history on'
                          : only === 'services'
                            ? 'cleared discovered services on'
                            : 'cleared collected data on';
                set(
                    verb,
                    orNull(filled([
                        has('logs') ? t(i('logs') === 1 ? ':count log line' : ':count log lines', { count: ActivityLine.compact(i('logs')) }) : null,
                        has('metrics') ? t(i('metrics') === 1 ? ':count usage reading' : ':count usage readings', { count: ActivityLine.compact(i('metrics')) }) : null,
                        has('services') ? t(i('services') === 1 ? ':count discovered service' : ':count discovered services', { count: ActivityLine.compact(i('services')) }) : null,
                    ]).join(', ')),
                    'warn',
                );
                break;
            }
            case 'machine.move_in': set('moved in', has('from') ? t('from :name', { name: s('from') }) : null); break;
            case 'machine.move_out': set('moved out', has('to') ? t('to :name', { name: s('to') }) : null, 'warn'); break;
            case 'machine.log_skip': {
                const none = floatval(meta.services ?? 0) + floatval(meta.patterns ?? 0) === 0;
                set(
                    none ? 'stopped skipping logs on' : 'changed which logs never leave',
                    none ? null : t(':services services and :patterns patterns skipped', { services: s('services', 0), patterns: s('patterns', 0) }),
                );
                break;
            }
            case 'machine.log_ip_masking': {
                const to = meta.to ?? 'off';
                set(
                    to === 'partial'
                        ? 'started masking IP addresses (partly) in logs from'
                        : to === 'hash'
                          ? 'started masking IP addresses (hashed) in logs from'
                          : 'stopped masking IP addresses in logs from',
                );
                break;
            }
            case 'machine.policy': set('changed the policy of', has('to') ? t('to :name', { name: s('to') }) : null); break;
            case 'machine.daemon_update': set('approved a daemon update on', has('to') ? t('to :name', { name: s('to') }) : null); break;
            case 'machine.daemon_updated': set('is on a new daemon', has('to') ? t(':from to :to', { from: s('from'), to: s('to') }) : null, 'good'); break;
            case 'daemon.update_waiting':
                set('is waiting for approval', has('machines') ? t(i('machines') === 1 ? 'on 1 machine' : 'on :count machines', { count: s('machines') }) : null);
                break;
            case 'machine.metadata': {
                const fields = meta.fields;
                const list = fields === undefined || fields === null ? null : (Array.isArray(fields) ? fields : typeof fields === 'object' ? Object.values(fields) : [fields]);
                set('changed the details of', list === null ? null : list.map((f) => t(strval(f))).join(', '));
                break;
            }
            case 'machines.metadata': set('changed the details of', t(i('machines') === 1 ? '1 machine' : ':count machines', { count: s('machines', 0) })); break;
            case 'machine.rename': set('renamed', has('from') ? t('from :name', { name: s('from') }) : null); break;
            case 'machine.environment': {
                const to = s('to');
                set('moved', has('to') ? t('to :name', { name: t(to.charAt(0).toUpperCase() + to.slice(1)) }) : null);
                break;
            }
            case 'machine.offline': set('stopped reporting', null, 'bad'); break;
            case 'machine.online': set('is reporting again', has('seconds') ? t('after :duration', { duration: duration(i('seconds')) }) : null, 'good'); break;
            case 'panel.disk_full':
            case 'machine.disk_full': set('is running out of disk', has('percent') ? t(':percent% full', { percent: s('percent') }) : null, 'warn'); break;
            case 'service.down': set('stopped unexpectedly', null, 'bad'); break;
            case 'service.up': set('is running again', has('seconds') ? t('after :duration', { duration: duration(i('seconds')) }) : null, 'good'); break;
            case 'service.crash_loop': set('keeps restarting', has('restarts') ? t(':count restarts', { count: s('restarts') }) : null, 'bad'); break;
            case 'monitor.add': set('added the monitor'); break;
            case 'monitor.update': set('changed the monitor'); break;
            case 'monitor.pause': set('paused the monitor'); break;
            case 'status_page.fleet': set(b('enabled') ? 'updated the fleet status page' : 'turned off the fleet status page'); break;
            case 'issues.dismiss': set('marked as read', 'in Needs attention'); break;
            case 'monitor.resume': set('resumed the monitor'); break;
            case 'monitor.remove': set('deleted the monitor', null, 'bad'); break;
            case 'monitor.down': set('went down', null, 'bad'); break;
            case 'monitor.up': set('is back up', has('seconds') ? t('after :duration', { duration: duration(i('seconds')) }) : null, 'good'); break;
            case 'backup.run': set('backed up'); break;
            case 'backup.failed': set('couldn’t be backed up', null, 'bad'); break;
            case 'backup.restore':
                if (b('undo')) set('undid the restore of', null, 'warn');
                else set('restored', has('from') ? t('from the backup of :name', { name: s('from') }) : null, 'warn');
                break;
            case 'backup.restore_failed': set('couldn’t be restored', null, 'bad'); break;
            case 'backups.schedule': {
                const schedule = meta.schedule ?? null;
                set(
                    'set backups for',
                    keeping(
                        t,
                        meta,
                        schedule === 'off'
                            ? t('to manual only')
                            : schedule === null
                              ? null
                              : t(has('destination') ? 'to :schedule to :destination' : 'to :schedule', { schedule: t(strval(schedule)), destination: s('destination') }),
                    ),
                );
                break;
            }
            case 'backup_destination.add': set('added the backup destination'); break;
            case 'backup_destination.remove': set('removed the backup destination', null, 'bad'); break;
            case 'status_page.publish': set('published the status page'); break;
            case 'status_page.unpublish': set('took down the status page', null, 'warn'); break;
            case 'status_page.update': set('changed the status page'); break;
            case 'status_page.incident_open': set('posted an incident:', null, 'warn'); break;
            case 'status_page.incident_update': set('posted an update on', null); break;
            case 'status_page.incident_resolve': set('resolved the incident', null); break;
            case 'status_page.incident_delete': set('deleted the incident', null, 'warn'); break;
            case 'plan.set_by_serveros':
                set(
                    a.subject ? 'moved the workspace to' : 'took the workspace off its plan',
                    a.subject ? orNull(trim(s('interval') + (has('until') ? t(', until :until', { until: s('until') }) : ''))) : null,
                );
                break;
            case 'plan.manual_ended': set('ended', 'when its time ran out', 'warn'); break;
            case 'plan.payment_failed':
                set(
                    'couldn’t renew',
                    has('until') ? t('because the payment didn’t go through; it ends on :until unless it’s paid', { until: s('until') }) : 'because the payment didn’t go through',
                    'warn',
                );
                break;
            case 'plan.ended': {
                const reason = meta.reason ?? null;
                set('ended', reason === 'unpaid' ? 'because the renewal was never paid' : reason === 'cancelled' || reason === 'expired' ? 'because the subscription was cancelled' : null, 'bad');
                break;
            }
            case 'plan.trial_extended':
                set('extended the trial', has('days', 'until') ? t('by :days days, to :until', { days: s('days'), until: s('until') }) : null, 'good');
                break;
            case 'member.invite': set('invited', has('role') ? t('as :role', { role: t(s('role')) }) : null); break;
            case 'member.uninvite': set('cancelled the invite for'); break;
            case 'member.role':
                if (was('via', 'sso_sync')) {
                    set(t('got the :role role from their SSO groups', { role: t(s('role')) }), has('from') ? t('(was :role)', { role: t(s('from')) }) : null);
                } else {
                    set('gave', has('role') ? t('the :role role', { role: t(s('role')) }) : 'a new role');
                }
                break;
            case 'role.create': set('added the role'); break;
            case 'role.update': set('changed the role'); break;
            case 'role.delete': set('deleted the role', null, 'warn'); break;
            case 'security.two_factor_on': set('required two-factor sign-in for everyone', null, 'good'); break;
            case 'security.two_factor_off': set('stopped requiring two-factor sign-in', null, 'warn'); break;
            case 'activity.export': set('exported the activity log', b('filtered') ? 'with filters' : null); break;
            case 'workspace.rename': set('renamed the workspace to', wasName()); break;
            case 'workspace.logo': set('changed the workspace logo'); break;
            case 'workspace.logo_remove': set('removed the workspace logo'); break;
            case 'workspace.theme_publish': set('published a new dashboard theme'); break;
            case 'workspace.theme_off': set('went back to the standard dashboard look'); break;
            case 'workspace.theme_image': set('uploaded a dashboard theme image'); break;
            case 'workspace.theme_image_remove': set('deleted a dashboard theme image'); break;
            case 'workspace.theme_share': set('shared the dashboard theme as'); break;
            case 'workspace.theme_unshare': set('stopped sharing the dashboard theme'); break;
            case 'workspace.theme_import': set('added the shared theme'); break;
            case 'workspace.log_storage_update':
                set(
                    b('added') ? 'added a log database at' : 'changed the log database at',
                    has('prune') ? (boolval(meta.prune) ? 'to delete lines after the plan’s retention' : 'to keep lines until you delete them') : null,
                );
                break;
            case 'workspace.log_storage_enable': set('started keeping logs in the database at', null, 'good'); break;
            case 'workspace.log_storage_disable': set('stopped keeping logs in the database at', 'so new lines go to ServerOS again', 'warn'); break;
            case 'workspace.log_storage_remove': set('removed the log database at', null, 'warn'); break;
            case 'workspace.license_add': set('added the ServerOS Business license for', null, 'good'); break;
            case 'workspace.license_remove': set('removed the ServerOS Business license for', null, 'warn'); break;
            case 'workspace.delete': set('deleted the workspace', null, 'bad'); break;
            case 'panel.update': set(meta.run_at ? 'scheduled an update to ServerOS' : 'started updating ServerOS to', null); break;
            case 'panel.update_cancelled': set('cancelled the update to ServerOS', null); break;
            case 'panel.backup_key_made': set('made a recovery key for the backups of', '(not used until it’s confirmed)'); break;
            case 'panel.backup_key': set(b('replaced') ? 'switched to a new recovery key for the backups of' : 'confirmed a recovery key for the backups of', null, b('replaced') ? 'warn' : 'neutral'); break;
            case 'panel.backups': set('changed the backup schedule of'); break;
            case 'panel.updated': set('is on', t(':to, updated from :from', { to: s('to'), from: s('from') }), 'good'); break;
            case 'panel.mail_test':
                if (b('failed')) set('couldn’t send a test email to', null, 'bad');
                else set('sent a test email to');
                break;
            case 'panel.update_failed': set('couldn’t update', t('to :version', { version: s('version') }), 'bad'); break;
            case 'panel.scheduler_stopped': set('has no recent scheduler heartbeat', null, 'bad'); break;
            case 'panel.worker_stopped': set('has no recent queue worker heartbeat', null, 'bad'); break;
            case 'panel.gateway_certificate_mismatch': set('answers with a certificate for another name', null, 'bad'); break;
            case 'panel.gateway_unreachable': set('is unreachable from the panel', null, 'bad'); break;
            case 'panel.gateway_certificate_expiring':
                if (b('expired')) set('has an expired gateway certificate', null, 'bad');
                else set('has a gateway certificate that expires', t('in :days days', { days: s('days', 0) }), 'warn');
                break;
            case 'panel.certificate_expiring':
                if (b('expired')) set('has an expired HTTPS certificate', null, 'bad');
                else set('has an HTTPS certificate that expires', t('in :days days', { days: s('days', 0) }), 'warn');
                break;
            case 'machine_group.create': set('created the machine group'); break;
            case 'machine_group.update':
                if (has('from')) set('renamed a machine group to', t('(was :name)', { name: s('from') }));
                else if (has('policy')) set('changed the policy of the machine group', t('to :name', { name: s('policy') }));
                else set('changed which machines are in the group');
                break;
            case 'machine_policy.create': set('created the machine policy'); break;
            case 'machine_policy.update':
                set('changed the machine policy', has('machines') ? t(i('machines') === 1 ? '1 machine follows it' : ':count machines follow it', { count: s('machines') }) : null);
                break;
            case 'machine_policy.default': set('made the default machine policy'); break;
            case 'machine_policy.reorder': set('changed which machine policy comes first'); break;
            case 'import.create':
                set(
                    was('source', 'file')
                        ? 'started an import from the Dokploy export'
                        : was('platform', Platform.COOLIFY)
                          ? 'started an import from Coolify at'
                          : 'started an import from Dokploy at',
                );
                break;
            case 'import.update':
                if (has('machine')) set('chose the machine for the import from', t('(:name)', { name: s('machine') }));
                else set('cleared the machine for the import from');
                break;
            case 'import.read':
                set(
                    was('source', 'file')
                        ? 'read the import again from the Dokploy export'
                        : was('platform', Platform.COOLIFY)
                          ? 'read the import again from Coolify at'
                          : 'read the import again from Dokploy at',
                );
                break;
            case 'import.delete': set('discarded the import from', null, 'warn'); break;
            case 'import.move': set('started moving the services from'); break;
            case 'import.service':
                set('started moving', has('as') ? t('from :platform, as :name in :project', { name: s('as'), project: s('project'), platform: Platform.name(meta.platform) }) : null);
                break;
            case 'import.failed': set('couldn’t move', t('from :platform', { platform: Platform.name(meta.platform) }), 'bad'); break;
            case 'import.copy': set('started copying the databases’ data from'); break;
            case 'import.data': set('copied the data of', t('from :platform', { platform: Platform.name(meta.platform) }) + (typeof meta.note === 'string' ? ` (${meta.note})` : '')); break;
            case 'tag.create': set('created the tag'); break;
            case 'tag.update':
                if (has('from')) set('renamed a tag to', t('(was :name)', { name: s('from') }));
                else set('changed the tag');
                break;
            case 'tag.merge': set('merged a tag into', wasName()); break;
            case 'tag.delete': set('deleted the tag', null, 'warn'); break;
            case 'tags.assign':
                set(
                    'changed the tags of',
                    t(s('type') === 'project' ? (i('count') === 1 ? '1 project' : ':count projects') : i('count') === 1 ? '1 machine' : ':count machines', { count: s('count', 0) }),
                );
                break;
            case 'machine_policy.delete': set('deleted the machine policy', null, 'warn'); break;
            case 'machine_group.delete': set('deleted the machine group', null, 'warn'); break;
            case 'service_group.create': set('created the service group'); break;
            case 'service_group.update':
                if (has('from')) set('renamed a service group to', t('(was :name)', { name: s('from') }));
                else if (has('services') || !has('inside')) set('changed which services are in the group');
                else set('moved the service group', s('inside') === '' ? t('to the top level') : t('into :name', { name: s('inside') }));
                break;
            case 'service_group.delete': set('deleted the service group', null, 'warn'); break;
            case 'external_service.add': set('added the external service'); break;
            case 'external_service.update': set(has('from') ? 'renamed an external service to' : 'changed the external service', wasName()); break;
            case 'external_service.remove': set('deleted the external service', null, 'warn'); break;
            case 'external_service.link': set('linked the external service', has('service') ? t('to :service', { service: s('service') }) : null); break;
            case 'external_service.unlink': set('unlinked the external service', has('service') ? t('from :service', { service: s('service') }) : null); break;
            case 'external_service.railway_action': {
                const words: Record<string, [string, Tone]> = {
                    restart: ['restarted', 'neutral'],
                    redeploy: ['redeployed', 'neutral'],
                    deploy_latest: ['deployed the latest commit of', 'neutral'],
                    stop: ['stopped', 'warn'],
                    rollback: ['rolled back', 'warn'],
                    cancel: ['cancelled a deploy of', 'neutral'],
                };
                const [verb, tone] = words[s('action')] ?? ['changed', 'neutral'];
                set(verb, t('at :provider', { provider: 'Railway' }), tone);
                break;
            }
            case 'external_service.railway_resize': {
                const to = RailwaySize.fromMeta(meta.to);
                const from = RailwaySize.fromMeta(meta.from);
                const keys = (['vcpus', 'memoryGb', 'replicas'] as const).filter((key) => to[key] !== null);
                const size = RailwaySize.label(to);
                if (size === '') set('changed', t('at :provider', { provider: 'Railway' }));
                else if (keys.every((key) => from[key] !== null)) set('changed', t('at :provider from :from to :to', { provider: 'Railway', from: RailwaySize.label(from), to: size }));
                else set('changed', t('at :provider to :to', { provider: 'Railway', to: size }));
                break;
            }
            case 'external_service.railway_domain': set('added a Railway domain to', has('domain') ? t('(:name)', { name: s('domain') }) : null); break;
            case 'external_service.railway_delete':
                set('deleted', has('environment') ? t('from :environment at :provider', { environment: s('environment'), provider: 'Railway' }) : t('at :provider', { provider: 'Railway' }), 'warn');
                break;
            case 'billing.receipts': set('changed where billing receipts go'); break;
            case 'cloud.order': set('ordered the Cloud server', has('size') ? t('(:size)', { size: s('size') }) : null); break;
            case 'cloud.delete': set('deleted the Cloud server', null, 'warn'); break;
            case 'cloud.suspend': set('was stopped for a payment', null, 'bad'); break;
            case 'cloud.resume': set('was paid for and started again', null, 'good'); break;
            case 'cloud.throttle': set('used its transfer for the month and was slowed down', null, 'warn'); break;
            case 'cloud.end': set('was deleted when its cancelled subscription ran out', null, 'warn'); break;
            case 'cloud.cancel': set('cancelled the Cloud server', has('until') ? t('(runs until :date)', { date: s('until') }) : null, 'warn'); break;
            case 'cloud.keep': set('kept the Cloud server running'); break;
            case 'project.create': set('created the project'); break;
            case 'project.delete': set('deleted the project', null, 'warn'); break;
            case 'project.link': set('connected', t('in a project')); break;
            case 'project.resource': set('added'); break;
            case 'project.add': set('added'); break;
            case 'project.remove': set('took', null, 'warn'); break;
            case 'project.rename': set('renamed a project to', wasName()); break;
            case 'project.unlink': set('disconnected', t('in a project'), 'warn'); break;
            case 'project.environment': set('made the environment', has('from') ? t('(a copy of :name)', { name: s('from') }) : null); break;
            case 'project.environment_update': set('changed the environment'); break;
            case 'project.environment_delete': set('deleted the environment', null, 'warn'); break;
            case 'project.refresh': set('copied data into', has('from') ? t('from :name', { name: s('from') }) : null); break;
            case 'project.promote': set('promoted'); break;
            case 'project.settings': set('changed the settings of'); break;
            case 'app.variables': set('changed the settings of'); break;
            case 'project.previews': set(b('enabled') ? 'turned on pull request previews for' : 'turned off pull request previews for'); break;
            case 'project.preview': set('opened a preview for pull request', has('commit') ? t('at :commit', { commit: s('commit') }) : null); break;
            case 'project.preview_update': set('updated the preview for pull request', has('commit') ? t('to :commit', { commit: s('commit') }) : null); break;
            case 'project.preview_closed': set('removed the preview for pull request', null, 'warn'); break;
            case 'project.preview_skipped': set('skipped a preview for pull request', has('reason') ? s('reason') : null, 'warn'); break;
            case 'github.code_repository': set('chose where the workspace’s code goes:', has('branch') ? t('on :branch', { branch: s('branch') }) : null); break;
            case 'github.machine_readme': set('added a machine’s readme to', has('number') ? t('as pull request #:number', { number: s('number') }) : null); break;
            case 'github.code_pull_request':
                set(b('updated') ? 'updated the workspace’s code in' : 'sent the workspace’s code to', has('number') ? t('as pull request #:number', { number: s('number') }) : null);
                break;
            case 'member.join':
                if (was('via', 'scim')) {
                    set('added', has('role') ? t('to the workspace as :role', { role: t(s('role')) }) : 'to the workspace', 'good');
                } else {
                    let after: string | null = null;
                    if (was('via', 'google_domain') && has('role', 'domain')) after = t('as :role, signed in with Google on :domain', { role: t(s('role')), domain: s('domain') });
                    else if (was('via', 'sso') && has('role')) after = t('as :role, signed in with SSO', { role: t(s('role')) });
                    else if (has('role')) after = t('as :role', { role: t(s('role')) });
                    set('joined the workspace', after, 'good');
                }
                break;
            case 'member.request': set('asked to join the workspace', has('domain') ? t('after signing in with Google on :domain', { domain: s('domain') }) : null); break;
            case 'member.request_approve': set('let in', has('role') ? t('as :role, who asked to join with Google', { role: t(s('role')) }) : null, 'good'); break;
            case 'member.request_deny': set('turned down the request to join from', null, 'warn'); break;
            case 'email_domain.add': set('added the domain', null); break;
            case 'email_domain.verified': set('verified the domain', null, 'good'); break;
            case 'email_domain.unverified':
                set(
                    a.byPerson() ? 'checked' : 'is no longer verified',
                    a.byPerson() ? 'and its TXT record is gone, so it’s no longer verified' : 'because its TXT record is gone',
                    'warn',
                );
                break;
            case 'email_domain.remove': set('removed the domain', null, 'warn'); break;
            case 'sign_in.domain_join': {
                const mode = meta.mode ?? null;
                set(
                    mode === 'auto'
                        ? 'let anyone on the workspace’s domains join'
                        : mode === 'request'
                          ? 'let anyone on the workspace’s domains ask to join'
                          : 'stopped people on the workspace’s domains joining without an invite',
                    has('role') && mode === 'auto' ? t('as :role', { role: t(s('role')) }) : null,
                );
                break;
            }
            case 'sign_in.require_google_on': set('required Google sign-in on the workspace’s domains', null, 'good'); break;
            case 'sign_in.require_google_off': set('stopped requiring Google sign-in', null, 'warn'); break;
            case 'sso.connection_create': set('set up the SSO connection', meta.type === 'saml' ? 'over SAML' : meta.type === 'oidc' ? 'over OpenID Connect' : null); break;
            case 'sso.connection_update': set('changed the SSO connection'); break;
            case 'sso.connection_delete': set('removed the SSO connection', null, 'warn'); break;
            case 'sso.connection_enable': set('turned on SSO sign-in with', null, 'good'); break;
            case 'sso.connection_disable': set('turned off SSO sign-in with', null, 'warn'); break;
            case 'sso.connection_test':
                if (b('ok')) set('ran a test sign-in with', 'and it worked', 'good');
                else set('ran a test sign-in with', 'and it didn’t work', 'warn');
                break;
            case 'sso.require_on': set('required SSO sign-in for members', null, 'good'); break;
            case 'sso.require_off': set('stopped requiring SSO sign-in', null, 'warn'); break;
            case 'sso.role_mapping_add': set('mapped the SSO group', has('role') ? t('to the :role role', { role: t(s('role')) }) : null); break;
            case 'sso.role_mapping_update': set('changed the role for the SSO group', has('role') ? t('to :role', { role: t(s('role')) }) : null); break;
            case 'sso.role_mapping_remove': set('stopped mapping the SSO group', 'to a role', 'warn'); break;
            case 'sso.encryption_rotation_start': set('started a new encryption certificate for'); break;
            case 'sso.encryption_rotation_finish': set('retired the old encryption certificate of', null, 'warn'); break;
            case 'sso.identity_unlink': set('unlinked the SSO sign-in of', has('connection') ? t('from :name', { name: s('connection') }) : null, 'warn'); break;
            case 'sso.identities_reset':
                set('changed the identity provider or certificate behind', t('so :count people with accounts of their own link again at their next sign-in', { count: s('count', 0) }), 'warn');
                break;
            case 'sso.identity_link': set('linked their ServerOS account to', 'after signing in to it', 'good'); break;
            case 'sso.account_reclaimed': set('took over an account that had never confirmed their email, by signing in to', null, 'warn'); break;
            case 'sso.logout_by_idp': set('was signed out by', 'after logging out there'); break;
            case 'sso.metadata_certificates_changed': set('has new signing certificates', 'from its metadata'); break;
            case 'sso.metadata_refresh_failed': set('couldn’t have its metadata read again', 'so the saved copy is kept', 'warn'); break;
            case 'console.unlock': set('unlocked the console'); break;
            case 'mcp.connect': set('connected', 'through MCP'); break;
            case 'job.abandon': set(t('gave up on the stuck :kind job for', { kind: s('kind').replaceAll('_', ' ') }), null, 'warn'); break;
            case 'app.settings':
                if (meta.deploy_on_push === true) set('turned on deploying each push for', t('to :branch', { branch: s('push_branch', 'main') }));
                else if (meta.deploy_on_push === false) set('turned off deploying each push for', was('reason', 'upload') ? 'since new code was uploaded' : null, 'warn');
                else if (has('push_branch')) set('changed the branch that deploys', t('to :branch', { branch: s('push_branch') }));
                else if (meta.push_only_newest === true) set('set only the newest push to build for');
                else if (meta.push_only_newest === false) set('set every push to build for');
                else if (meta.snapshot_before === true) set('turned on the snapshot before each deploy of');
                else if (meta.snapshot_before === false) set('turned off the snapshot before each deploy of', null, 'warn');
                else set('changed which database is snapshotted before deploys of');
                break;
            case 'app.site':
                if (meta.maintenance === true) set('put up the maintenance page for', null, 'warn');
                else if (meta.maintenance === false) set('took down the maintenance page for', null, 'good');
                else if (meta.password === true) set('put a password on');
                else if (meta.password === false) set('took the password off', null, 'warn');
                else if (has('password_changed')) set('changed the password for');
                else if (meta.www === true) set('turned on the www redirect for');
                else if (meta.www === false) set('turned off the www redirect for');
                else if (has('redirects')) set('changed the redirects of');
                else set('changed the maintenance page for');
                break;
            case 'app.deploy_key': set('made a deploy key for', 'to fetch its private repository'); break;
            case 'app.build':
                set(
                    'changed how it builds and runs',
                    has('changed') && Array.isArray(meta.changed) ? t('(:what)', { what: (meta.changed as unknown[]).map((f) => strval(f).replaceAll('_', ' ')).join(', ') }) : null,
                );
                break;
            case 'app.hook':
                if (meta.revoked === true) set('turned off the deploy hook for', null, 'warn');
                else if (meta.regenerated === true) set('made a new deploy hook for', 'so the old address stops working');
                else set('made a deploy hook for');
                break;
            case 'app.schedules': set('changed the scheduled commands of'); break;
            case 'app.scaling':
                if (meta.mode === 'manual') {
                    const n = i('replicas', 1);
                    set('scaled', t('to :count', { count: transChoice(':count copy|:count copies', n, { count: n }) }) + elsewhere());
                } else if (meta.mode === 'auto') {
                    set('turned on auto-scaling for', t('(:min to :max copies, :target% CPU)', { min: i('min', 1), max: i('max', 1), target: i('cpu_target', 0) }) + elsewhere());
                } else {
                    set('turned off scaling for', null, 'warn');
                }
                break;
            case 'app.load_balancer':
                set('updated load balancing for', has('driver') ? t('(:driver)', { driver: s('driver') }) : null);
                break;
            case 'app.elastic_scaling':
                set(
                    b('enabled') ? 'turned on cloud workers for' : 'turned off cloud workers for',
                    b('enabled') && has('max_nodes') ? t('(up to :max servers)', { max: s('max_nodes') }) : null,
                );
                break;
            case 'app.elastic_node_provisioned':
                set('started a cloud worker for', has('name', 'provider') ? t('(:name at :provider)', { name: s('name'), provider: s('provider') }) : null);
                break;
            case 'app.elastic_node_draining':
                set('started draining a cloud worker for', has('name', 'provider') ? t('(:name at :provider)', { name: s('name'), provider: s('provider') }) : null, 'warn');
                break;
            case 'app.elastic_node_terminated':
                set('removed a cloud worker for', has('name', 'provider') ? t('(:name at :provider)', { name: s('name'), provider: s('provider') }) : null, 'warn');
                break;
            case 'app.schedule_skipped':
                set('didn’t run a scheduled command in', t(':schedule: :reason', { schedule: s('schedule'), reason: rtrim(s('reason'), '.') }), 'warn');
                break;
            case 'app.dns_point':
                set(t('pointed :domain at', { domain: s('domain') }), was('change', 'took_over') ? 'through Cloudflare, in place of the record that was there' : 'through Cloudflare');
                break;
            case 'app.dns_remove':
                if (b('deleted')) set(t('removed the Cloudflare record for :domain from', { domain: s('domain') }), null, 'warn');
                else set(t('stopped managing the Cloudflare record for :domain of', { domain: s('domain') }));
                break;
            case 'app.dns_proxied':
                set(t(b('proxied') ? 'turned on Cloudflare’s proxy for :domain of' : 'turned off Cloudflare’s proxy for :domain of', { domain: s('domain') }));
                break;
            case 'app.cache_purge': set('purged Cloudflare’s cache for'); break;
            case 'app.cache_purge_setting': set(b('on') ? 'turned on purging Cloudflare’s cache after each deploy of' : 'turned off purging Cloudflare’s cache after each deploy of'); break;
            case 'app.limits':
                if ((meta.cpus ?? null) === null && (meta.memory_mb ?? null) === null) {
                    set('took the CPU and memory limits off');
                } else {
                    set(
                        'limited',
                        t('to :limits', {
                            limits: filled([
                                has('cpus') ? strval(meta.cpus) + ' ' + (floatval(meta.cpus) === 1.0 ? 'CPU' : 'CPUs') : null,
                                has('memory_mb') ? strval(meta.memory_mb) + ' MB' : null,
                            ]).join(', '),
                        }),
                    );
                }
                break;
            case 'app.image_push_setting':
                if (meta.new_address === true) set('made a new webhook address for', paren('image'), 'warn');
                else if (meta.on === true) set('turned on redeploying when a new image is pushed for', paren('image'));
                else set('turned off redeploying when a new image is pushed for', null, 'warn');
                break;
            case 'app.image_pushed': set('redeployed', t('because a new image of :image was pushed (:digest)', { image: s('image'), digest: s('digest') })); break;
            case 'registry.add': set('added a login for the registry', has('username') ? t('as :username', { username: s('username') }) : null); break;
            case 'registry.update': set('changed the login for the registry', has('username') ? t('to :username', { username: s('username') }) : null); break;
            case 'registry.remove': set('removed the login for the registry', null, 'warn'); break;
            // What a machine says of a one-time token. None of it shows the token was used, or by whom.
            case 'secret.token_used':
            case 'secret.token_invalid':
            case 'secret.token_mismatch': {
                const words = { settings: someNames(meta.settings, t), host: s('host') };
                if (a.action === 'secret.token_used') {
                    set('stopped a deploy of', t('(:settings from OpenBao at :host): OpenBao turned down its one-time token before it was due to run out, so it may already have been used. Have an OpenBao operator look for its wrap and any unwrap of it in the audit log.', words), 'bad');
                } else if (a.action === 'secret.token_invalid') {
                    set('stopped a deploy of', t('(:settings from OpenBao at :host): OpenBao says its one-time token is invalid or unavailable. It may have run out, been revoked or been used. Check whether the deploy waited until the token ran out, and look in OpenBao’s audit log for a revoke or unwrap of it.', words), 'warn');
                } else {
                    set('stopped a deploy of', t(meta.reason === 'wrap_route'
                        ? '(:settings from OpenBao at :host): its one-time token was made with sys/wrapping/wrap, which wraps whatever it is given, so it wasn’t unwrapped. Have an OpenBao operator look for its wrap in the audit log.'
                        : meta.reason === 'other_path' && has('path')
                          ? '(:settings from OpenBao at :host): its one-time token wasn’t made for :path, so it wasn’t unwrapped. Have an OpenBao operator look for its wrap in the audit log.'
                          : '(:settings from OpenBao at :host): its one-time token wasn’t made for the path ServerOS read, so it wasn’t unwrapped. Have an OpenBao operator look for its wrap in the audit log.', { ...words, path: s('path') }), 'bad');
                }
                break;
            }
            case 'secret.read': {
                const parts = [
                    trim(t(':settings from :secrets', { settings: someNames(meta.settings, t), secrets: someNames(meta.secrets, t) }) + (has('account') ? ' ' + t('(OpenBao at :account)', { account: s('account') }) : '')),
                    // What started the deploy: a push runs as whoever turned it on, so the person alone doesn't say.
                    b('retry') ? t('for a deploy sent again') : null,
                    deployCause(meta.trigger ?? null, t),
                    b('held') ? t('once the deploy before it finished') : null,
                    b('unconfirmed') ? t('though the gateway didn’t confirm it took the job') : null,
                ];
                set('sent one-time tokens for secrets to', parts.filter((part): part is string => part !== null && part !== '').join(', '));
                break;
            }
            case 'secret.changed':
            case 'secret.unchecked':
            case 'secret.unreadable': {
                const secrets = Array.isArray(meta.secrets) ? meta.secrets.map(strval).join(', ') : '';
                if (a.action === 'secret.changed') {
                    set('noticed a secret changed in OpenBao for', t('(:secrets). Deploy it again to pick it up.', { secrets }), 'warn');
                } else if (a.action === 'secret.unreadable') {
                    set('noticed a secret can’t be read in OpenBao for', t(meta.reason === 'destroyed'
                        ? '(:secrets). Its newest version was destroyed, so deploying it again fails until there is a newer one.'
                        : meta.reason === 'missing'
                          ? '(:secrets). The secret no longer exists, so deploying it again fails until it’s made again.'
                          : '(:secrets). Its newest version was deleted, so deploying it again fails until there is one to read.', { secrets }), 'warn');
                } else {
                    set('couldn’t check secrets in OpenBao with', t(b('http')
                        ? '(:secrets). Its address uses http, so nothing signs in to it, and a change to them isn’t noticed until it’s moved to https.'
                        : '(:secrets). Its sign-in can’t read their metadata, or OpenBao didn’t answer, so a change to them isn’t noticed until it can.', { secrets }), 'warn');
                }
                break;
            }
            case 'integration.openbao_address': set('changed the address of', t('from :from to :to', { from: s('from'), to: s('to') }), 'good'); break;
            case 'integration.connect': set('connected', provider(), 'good'); break;
            case 'integration.reconnect': set('connected', has('provider') ? t('again (:provider)', { provider: s('provider') }) : 'again', 'good'); break;
            case 'integration.rename': set('renamed an account to', wasName()); break;
            case 'integration.openbao_paths': set('changed the paths settings can point at in', s('paths') !== '' ? t('to :paths', { paths: s('paths') }) : t('to any path'), s('paths') !== '' ? 'neutral' : 'warn'); break;
            case 'integration.tailscale_tags': set('changed the tags for new machines on', s('tags') !== '' ? t('to :tags', { tags: s('tags') }) : t('to none')); break;
            case 'integration.railway_import': set(t(i('count') === 1 ? 'imported :count service from' : 'imported :count services from', { count: i('count') }), provider(), 'good'); break;
            case 'integration.railway_create':
                set('made', has('account') ? t('at :provider (:account)', { provider: s('provider', 'Railway'), account: s('account') }) : t('at :provider', { provider: s('provider', 'Railway') }), 'good');
                break;
            case 'integration.check':
                if (b('ok')) set('checked', 'and it works again', 'good');
                else set('checked', 'and it was turned down', 'bad');
                break;
            case 'integration.disconnect': set('disconnected', provider(), 'warn'); break;
            case 'integration.routing': set('changed what goes to', provider()); break;
            case 'integration.regions': set('changed the regions ServerOS looks in for', has('regions') ? t('to :regions', { regions: s('regions') }) : null); break;
            case 'integration.test':
                if (b('ok')) set('sent a test event to', null, 'good');
                else set('sent a test event to', 'and it didn’t go through', 'bad');
                break;
            case 'integration.retry': set('sent again what failed to go to'); break;
            case 'integration.storage_setup':
                if (boolval(meta.ok ?? true)) set('set up backups in the bucket', provider(), 'good');
                else set('made the bucket', t('but couldn’t finish setting up backups in it'), 'bad');
                break;
            case 'integration.storage_retry':
                if (boolval(meta.ok ?? true)) set('finished setting up backups in the bucket', provider(), 'good');
                else set('tried again to set up backups in the bucket', t('and it didn’t work'), 'bad');
                break;
            case 'integration.storage_keys': set('added an access key for the bucket', provider(), 'good'); break;
            case 'integration.storage_retention':
                set('changed how long backups stay in', has('keep_days') ? t('to :days days', { days: i('keep_days') }) : t('to keep every backup'));
                break;
            case 'integration.incident_open': set('opened', t('in :provider', { provider: s('provider') }), 'warn'); break;
            case 'integration.incident_resolve': set('closed', t('in :provider', { provider: s('provider') }), 'good'); break;
            case 'integration.n8n_activate': set('turned on', 'in n8n', 'good'); break;
            case 'integration.n8n_starter': set('made', b('key') ? 'in n8n, with a read-only API key' : 'in n8n', 'good'); break;
            case 'integration.grafana_push': set('started sending metrics to', has('host') ? t('through :host', { host: s('host') }) : null, 'good'); break;
            case 'integration.grafana_push_update': set('changed where metrics go for', has('host') ? t('to :host', { host: s('host') }) : null); break;
            case 'integration.grafana_push_stop': set('stopped sending metrics to', null, 'warn'); break;
            case 'integration.grafana_dashboard': set('made the workspace dashboard in', has('datasource') ? t('reading :source', { source: s('datasource') }) : null, 'good'); break;
            case 'integration.grafana_dashboard_update': set('updated the workspace dashboard in', has('datasource') ? t('reading :source', { source: s('datasource') }) : null); break;
            case 'integration.metrics_token': set('made the metrics token', has('account') ? t('for :account', { account: s('account') }) : null); break;
            case 'integration.metrics_token_revoke': set('revoked the metrics token', has('account') ? t('of :account', { account: s('account') }) : null, 'warn'); break;
            case 'app.sentry': set('linked', t('to the Sentry project :project', { project: s('project') })); break;
            case 'app.sentry_off': set('unlinked', 'from Sentry', 'warn'); break;
            case 'app.push_replaced': set('skipped an older push to', t(':commit, since :newer came after it', { commit: s('commit'), newer: s('newer') })); break;
            case 'app.push_skipped':
                set('didn’t deploy a push to', t(':commit to :branch: :reason', { commit: s('commit'), branch: s('branch'), reason: rtrim(s('reason'), '.') }), 'warn');
                break;
            case 'backup_destination.update': set('changed the backup destination', wasName()); break;
            case 'backup_destination.retry': set('set up the backup destination again'); break;
            case 'workspace.create': set('created the workspace', null, 'good'); break;
            case 'workspace.trial_plan': set('moved the free trial to', wasName()); break;
            case 'workspace.card_trial': set('added a card to start the free trial of', has('until') ? t('first charged on :date', { date: s('until') }) : null, 'good'); break;
            case 'plan.started': set('subscribed to', billed(meta), 'good'); break;
            case 'plan.changed': set(has('from') ? t('moved the workspace from :from to', { from: s('from') }) : 'moved the workspace to', billed(meta)); break;
            case 'member.remove': {
                let after: string;
                if (!was('via', 'scim')) after = 'from the workspace';
                else if (was('reason', 'deleted')) after = b('signed_out') ? 'from the workspace, deleted in the identity provider, and signed them out' : 'from the workspace, deleted in the identity provider';
                else after = b('signed_out') ? 'from the workspace, deactivated in the identity provider, and signed them out' : 'from the workspace, deactivated in the identity provider';
                set('removed', after, 'bad');
                break;
            }
            case 'scim.token_create': set('created the SCIM token'); break;
            case 'scim.token_revoke': set('revoked the SCIM token', null, 'warn'); break;
            case 'scim.default_role':
                set(has('role') ? t('made people provisioned with SCIM join as :role', { role: t(s('role')) }) : 'changed the role for people provisioned with SCIM');
                break;
            case 'scim.user_link': set('started managing', 'who was already a member'); break;
            case 'scim.account_reclaimed': set('removed every sign-in method from', 'whose account had never confirmed its email', 'warn'); break;
            case 'scim.user_delete': set('stopped managing', null, 'warn'); break;
            case 'scim.email_kept':
                set('kept the sign-in email of', has('email', 'sent') ? t('as :email; the identity provider now sends :sent', { email: s('email'), sent: s('sent') }) : null, 'warn');
                break;
            case 'scim.owner_kept': set('didn’t remove', 'because they own the workspace', 'warn'); break;
            case 'scim.group_create': set('added the group', has('members') ? t(i('members') === 1 ? 'with :count member' : 'with :count members', { count: i('members') }) : null); break;
            case 'scim.group_rename': set('renamed a group to', wasName()); break;
            case 'scim.group_members':
                set(
                    'changed who’s in the group',
                    orNull(filled([
                        has('added') ? t(':count added', { count: i('added') }) : null,
                        has('removed') ? t(':count removed', { count: i('removed') }) : null,
                    ]).join(', ')),
                );
                break;
            case 'scim.group_delete': set('deleted the group', null, 'warn'); break;
            case 'member.leave': set('left the workspace'); break;
            case 'alerts.update': set('changed where alerts go'); break;
            case 'alerts.chat_link': {
                const words: Record<string, string> = { telegram: 'linked their Telegram account', discord: 'linked their Discord account', slack: 'linked their Slack account' };
                set(words[strval(meta.channel)] ?? 'linked their chat account', null, 'good');
                break;
            }
            case 'alerts.chat_unlink': {
                const words: Record<string, string> = { telegram: 'unlinked their Telegram account', discord: 'unlinked their Discord account', slack: 'unlinked their Slack account' };
                set(words[strval(meta.channel)] ?? 'unlinked their chat account', null, 'warn');
                break;
            }
            case 'mcp.key_create': set('created the MCP key'); break;
            case 'api.key_create': set('created the API key'); break;
            case 'domain.add': set('connected the domain'); break;
            case 'domain.active': set('is live', null, 'good'); break;
            case 'domain.remove': set('disconnected the domain', null, 'warn'); break;
            case 'api.key_revoke': set('revoked the API key', null, 'warn'); break;
            case 'mcp.revoke':
                if (b('by_client')) set('disconnected itself from MCP', has('person') ? t('(:person’s connection)', { person: s('person') }) : null, 'warn');
                else if (was('kind', 'oauth')) set('disconnected', 'from MCP', 'warn');
                else set('revoked the MCP key', null, 'warn');
                break;
            case 'machine.maintenance':
                set(
                    'started maintenance on',
                    has('minutes') ? t(boolval(meta.reason ?? null) ? 'for :duration: :reason' : 'for :duration', { duration: duration(i('minutes') * 60), reason: s('reason') }) : null,
                    'warn',
                );
                break;
            case 'machine.maintenance_end': set('ended maintenance on', null, 'good'); break;
            case 'machine.maintenance_scheduled': set('planned maintenance on', has('starts_at') ? t('for :when', { when: at(meta.starts_at) }) : null); break;
            case 'machine.maintenance_cancelled': set('called off maintenance on', null, 'warn'); break;
            case 'machine.maintenance_done': set('finished maintenance on', has('outcome') ? s('outcome') : null, 'good'); break;
            case 'updates.check_all': set('checked for updates', t(i('machines') === 1 ? 'on :count machine' : 'on :count machines', { count: i('machines') })); break;
            case 'updates.rollout':
                set(
                    has('scheduled_for') ? 'planned the rollout' : 'started the rollout',
                    orNull(trim(filled([
                        t(i('machines') === 1 ? 'on :count machine' : 'on :count machines', { count: i('machines') }),
                        was('mode', 'exact') ? t('exact versions') : null,
                        has('batch') ? t(':count at a time', { count: i('batch') }) : null,
                        has('scheduled_for') ? t('for :when', { when: at(meta.scheduled_for) }) : null,
                    ]).join(', '))),
                    'warn',
                );
                break;
            case 'updates.rollout_cancel': set('cancelled the rollout', null, 'warn'); break;
            case 'updates.rollout_done':
                set(
                    'finished the rollout',
                    filled([
                        t(':done done, :failed failed, :skipped skipped', { done: i('done'), failed: i('failed'), skipped: i('skipped') }),
                        Array.isArray(meta.restarted) && meta.restarted.length > 0 ? t('May have restarted :units', { units: (meta.restarted as unknown[]).map(strval).join(', ') }) : null,
                        Array.isArray(meta.held) && meta.held.length > 0 ? t('Held back :packages', { packages: (meta.held as unknown[]).map(strval).join(', ') }) : null,
                    ]).join('. '),
                    was('state', 'failed') ? 'bad' : 'good',
                );
                break;
            case 'updates.hold':
                set('held', t(i('machines') === 1 ? 'at their version on :count machine' : 'at their version on :count machines', { count: i('machines') }), 'warn');
                break;
            case 'updates.unhold': set('let go of', t(i('machines') === 1 ? 'on :count machine' : 'on :count machines', { count: i('machines') })); break;
            case 'monitor.mute': set('muted the monitor', has('minutes') ? t('for :duration', { duration: duration(i('minutes') * 60) }) : null, 'warn'); break;
            case 'monitor.unmute': set('unmuted the monitor'); break;
            case 'agent.task': set('gave agents the task', i('agents', 1) > 1 ? t(':count agents', { count: i('agents') }) : null); break;
            case 'agent.task.delete': set('deleted the agent task', null, 'bad'); break;
            case 'agent.more': set('started more agents on', i('waiting') > 0 ? t(':count waiting for room', { count: i('waiting') }) : null); break;
            case 'agent.follow_up': set('followed up on the agent task'); break;
            case 'agent.merge': set('merged the agent’s pull request for', has('commit') ? s('commit') : null, 'good'); break;
            case 'workflow.add': set('created the workflow'); break;
            case 'workflow.update': set('changed the workflow'); break;
            case 'workflow.enable': set('turned on the workflow', null, 'good'); break;
            case 'workflow.disable': set('turned off the workflow', null, 'warn'); break;
            case 'workflow.remove': set('deleted the workflow', null, 'bad'); break;
            case 'workflow.webhook': set('made a new webhook URL for'); break;
            case 'workflow.cancel': set('stopped a run of', null, 'warn'); break;
            case 'workflow.agent_access':
                if (was('access', 'auto')) set('let agents run the workflow', null, 'warn');
                else if (was('access', 'ask')) set('let agents ask to run the workflow');
                else set('stopped agents running the workflow');
                break;
            case 'workflow.run':
                if (!a.byPerson()) {
                    const trigger = meta.trigger ?? null;
                    set(
                        'ran',
                        trigger === 'schedule'
                            ? 'on schedule'
                            : trigger === 'webhook'
                              ? 'from its webhook'
                              : trigger === null || trigger === 'manual'
                                ? null
                                : t('after :trigger', { trigger: strval(trigger).replace(/[._]/g, ' ') }),
                    );
                } else {
                    set('ran the workflow', has('agent_name') ? t('through :agent', { agent: s('agent_name') }) : null);
                }
                break;
            case 'workflow.ask': set('asked to run the workflow', has('agent_name') ? t('through :agent, waiting for approval', { agent: s('agent_name') }) : null, 'warn'); break;
            case 'workflow.approve': set('approved an agent’s run of', has('agent_name') ? t('asked through :agent', { agent: s('agent_name') }) : null, 'warn'); break;
            case 'workflow.decline': set('turned down an agent’s run of', has('why') ? s('why') : null); break;
            case 'workflow.undo':
                set(
                    was('undo', 'start')
                        ? 'started again what an agent’s run stopped in'
                        : was('undo', 'stop')
                          ? 'stopped again what an agent’s run started in'
                          : was('undo', 'restore')
                            ? 'restored the snapshot taken before an agent’s step in'
                            : 'rolled back what an agent’s run deployed in',
                    has('agent_name') ? t('asked through :agent', { agent: s('agent_name') }) : null,
                    'warn',
                );
                break;
            case 'workflow.expire': set('wasn’t approved in time, so the agent’s run didn’t start', null, 'warn'); break;
            case 'workflow.failed': set('failed', null, 'bad'); break;
            case 'workflow.skipped':
                if (was('reason', 'late')) set('skipped a late push', t(':commit to :branch, a newer push already ran', { commit: s('commit'), branch: s('branch') }), 'warn');
                else set('skipped a repeat push', t(':commit to :branch already ran', { commit: s('commit'), branch: s('branch') }), 'warn');
                break;
            case 'ai.connect': set('connected their own AI key:', null, 'warn'); break;
            case 'ai.update': set('changed their AI key for'); break;
            case 'ai.disconnect': set('removed their AI key for', null, 'warn'); break;
            case 'ai.models': set('changed the model for', has('model') ? t('to :model', { model: s('model') }) : t('back to the first key connected')); break;
            case 'ai.test':
                if (b('ok')) set('sent a test prompt to', has('model') ? t('(:model)', { model: s('model') }) : null, 'good');
                else set('sent a test prompt to', 'and it didn’t answer', 'bad');
                break;
            case 'fix.start': set('asked the agent to look into'); break;
            case 'fix.approve': set('approved the agent’s fix', t(i('steps') === 1 ? ':count step' : ':count steps', { count: i('steps') }), 'warn'); break;
            case 'fix.decline': set('turned down the agent’s fix'); break;
            case 'fix.done': set('fixed', null, 'good'); break;
            case 'fix.failed': set('couldn’t fix', null, 'bad'); break;
            default:
                break;
        }

        const raw = (key: string): string | null => (meta[key] === undefined || meta[key] === null ? null : (meta[key] as string));
        if (a.action === 'console.command' && details) {
            out.detail = raw('command');
            out.mono = true;
        } else if (a.action === 'backup.failed' || a.action === 'backup.restore_failed' || a.action === 'panel.update_failed' || a.action === 'machine.ssh_access.failed') {
            out.detail = raw('error');
        } else if (a.action === 'monitor.down') {
            out.detail = raw('cause');
        } else if (a.action === 'integration.railway_import') {
            out.detail = raw('names');
        } else if (a.action === 'integration.railway_create') {
            out.detail = raw('from');
        } else if (a.action === 'machine.ssh_access.end') {
            out.detail = t(was('reason', 'left') ? 'They left the workspace.' : 'Their access expired.');
        }

        if (!a.byPerson() && LEADS.includes(a.action)) out.leads = true;

        return out;
    },

    compact(n: number): string {
        const short = (v: number) => rtrim(rtrim(numberFormat(v, 1), '0'), '.');
        if (n >= 1_000_000_000) return short(n / 1_000_000_000) + 'B';
        if (n >= 1_000_000) return short(n / 1_000_000) + 'M';
        return numberFormat(n);
    },

    /** Who did it: ServerOS Support for View as, the person (or the name kept after their account went), SCIM, or null for ServerOS. */
    async actor(a: Activity, staff = false): Promise<Actor | null> {
        if (a.impersonation_session_id !== null && a.impersonation_session_id !== undefined) {
            const support = __(AuditContext.SUPPORT);
            const admin = staff ? ((await a.related<ImpersonationSession | null>('impersonation'))?.admin_name ?? null) : null;
            return { name: admin === null ? support : `${support} (${admin})`, email: null, avatar: null, support: true };
        }

        const user = a.user_id === null || a.user_id === undefined ? null : await a.related<User | null>('user');
        const name = user?.name ?? a.actor_name;
        const meta = (a.meta ?? {}) as Record<string, unknown>;
        if ((name === null || name === undefined) && meta.via === 'scim') {
            const client = meta.client ?? null;
            return { name: typeof client === 'string' && client !== '' ? `${client} (SCIM)` : 'SCIM', email: null, avatar: null, support: false };
        }
        if (name === null || name === undefined) return null;

        return { name, email: user?.email ?? a.actor_email, avatar: user?.avatar ?? null, support: false };
    },

    async sentence(a: Activity, line: Pick<Line, 'verb' | 'subject' | 'after' | 'leads'> | null = null): Promise<string> {
        line ??= ActivityLine.describe(a, false);

        const words: unknown[] = line.leads ? [line.subject, line.verb] : [(await ActivityLine.actor(a))?.name ?? 'ServerOS', line.verb, line.subject];
        words.push(line.after);
        const machine = a.machine_id === null || a.machine_id === undefined ? null : await a.related<Machine | null>('machine');
        if (machine !== null && line.subject !== machine.name) {
            words.push(__('on :machine', { machine: machine.name }));
        }

        return words.map((w) => strval(w).trim()).filter((w) => w !== '').join(' ');
    },
};
