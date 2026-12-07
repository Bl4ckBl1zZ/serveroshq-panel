/**
 * App\Support\Machines\SshAccess (app/Support/Machines/SshAccess.php): people's SSH
 * keys on a machine. The Access tab (view), key parsing, what the machine answered
 * (finished), the notices, sending add/remove jobs and the sweep.
 */
import crypto from 'node:crypto';
import { sql } from 'kysely';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { app } from '@/server/laravel/container';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { Machine } from '@/server/models/Machine';
import { MachineSshAccess } from '@/server/models/MachineSshAccess';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { SshAccessNotice, type SshAccessKind } from '@/server/notifications/SshAccessNotice';

export interface ParsedKey {
    type: string;
    body: string;
    comment: string | null;
    fingerprint: string;
}

const PHP_TRIM = ' \t\n\r\0\x0B';

function phpTrim(s: string, chars = PHP_TRIM): string {
    let start = 0;
    let end = s.length;
    while (start < end && chars.includes(s[start])) start++;
    while (end > start && chars.includes(s[end - 1])) end--;
    return s.slice(start, end);
}

/** preg_split('/\s+/', $s, $limit) (PCRE \s: space, \t \n \v \f \r). */
function pregSplitWhitespace(s: string, limit: number): string[] {
    const parts: string[] = [];
    const re = /[ \t\n\x0B\f\r]+/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while (parts.length < limit - 1 && (match = re.exec(s)) !== null) {
        parts.push(s.slice(last, match.index));
        last = match.index + match[0].length;
    }
    parts.push(s.slice(last));
    return parts;
}

/** base64_decode($s, true) for a string already limited to the alphabet plus trailing '='. */
function strictBase64(body: string): Buffer | null {
    const data = body.replace(/=+$/, '');
    const padding = body.length - data.length;
    if (data.length % 4 === 1) return null;
    if (padding > 0 && (padding > 2 || (data.length + padding) % 4 !== 0)) return null;
    return Buffer.from(data, 'base64');
}

/** Membership pivot role of a member loaded through workspace.members(). */
function pivotRole(member: User): string {
    const pivot = member.getRelation('pivot') as { getAttribute(key: string): unknown } | Record<string, unknown> | null | undefined;
    if (!pivot) return '';
    const value = typeof (pivot as { getAttribute?: unknown }).getAttribute === 'function' ? (pivot as { getAttribute(key: string): unknown }).getAttribute('role') : (pivot as Record<string, unknown>).role;
    return value === null || value === undefined ? '' : String(value);
}

export class SshAccess {
    static readonly phpClass = 'App\\Support\\Machines\\SshAccess';

    static readonly KIND = 'ssh_key';
    static readonly TIMEOUT_SECS = 60;
    static readonly EXPIRY_DAYS = [1, 7, 30, 90];
    static readonly KEY_TYPES = ['ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'sk-ssh-ed25519@openssh.com'];
    private static readonly HISTORY_DAYS = 7;

    /**
     * A public key as the daemon takes it (the same types and characters it
     * accepts), with the SHA256 fingerprint ssh-keygen -l shows.
     */
    static parseKey(key: string): ParsedKey | null {
        const parts = pregSplitWhitespace(phpTrim(key), 3);
        const type = parts[0] ?? '';
        const body = parts[1] ?? '';
        if (!SshAccess.KEY_TYPES.includes(type) || Buffer.byteLength(body) <= 20 || !/^[A-Za-z0-9+/]+=*$/.test(body)) return null;
        const blob = strictBase64(body);
        if (blob === null || blob.length < 8) return null;
        const length = blob.readUInt32BE(0);
        if (blob.subarray(4, 4 + length).toString('latin1') !== type) return null;
        const comment = phpTrim((parts[2] ?? '').replace(/[^\x20-\x7E]/g, ''));

        return {
            type,
            body,
            comment: comment === '' ? null : comment.slice(0, 120),
            fingerprint: 'SHA256:' + crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, ''),
        };
    }

    static typeLabel(type: string | null): string | null {
        switch (type) {
            case 'ssh-ed25519':
                return 'ED25519';
            case 'sk-ssh-ed25519@openssh.com':
                return 'ED25519-SK';
            case 'ssh-rsa':
                return 'RSA';
            case 'ecdsa-sha2-nistp256':
            case 'ecdsa-sha2-nistp384':
                return 'ECDSA';
            default:
                return null;
        }
    }

    static async canApprove(workspace: Workspace, user: User): Promise<boolean> {
        return workspace.allows(user, WorkspacePermission.ManageMembers);
    }

    /** Whether this key already has, or is on its way to having, access to the machine. */
    static async taken(machine: Machine, fingerprint: string, login: string): Promise<boolean> {
        return MachineSshAccess.query().where('machine_id', machine.id).where('login', login).where('fingerprint', fingerprint).scope('listed').exists();
    }

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    /** app(SshAccess::class): a test can bind its own. */
    static make(): SshAccess {
        return app.make<SshAccess>(SshAccess.phpClass, () => new SshAccess());
    }

    /** Ask the machine to add the key. Throws a RuntimeException, with why, when it can't take work. */
    async add(access: MachineSshAccess, actor: User): Promise<void> {
        await this.send(access, actor, 'add');
        await access.forceFill({ state: MachineSshAccess.ADDING, error: null }).save();
    }

    /** Ask the machine to take the key off. Throws a RuntimeException, with why, when it can't take work. */
    async remove(access: MachineSshAccess, actor: User): Promise<void> {
        await this.send(access, actor, 'remove');
        await access.forceFill({ state: MachineSshAccess.REMOVING, error: null }).save();
    }

    private async send(access: MachineSshAccess, actor: User, action: string): Promise<void> {
        const machine = (await access.related<Machine>('machine'))!;
        const reason = await this.queue.unavailable(machine, SshAccess.KIND);
        if (reason !== null) {
            throw new RuntimeException(reason);
        }
        if (access.public_key == null) {
            throw new RuntimeException('There’s no key to send yet.');
        }

        if (!(MachineSshAccess.LOGINS as readonly unknown[]).includes(access.login)) {
            throw new RuntimeException('ServerOS doesn’t manage keys for that login.');
        }

        const job = await this.queue.queue(
            machine,
            actor,
            SshAccess.KIND,
            { type: SshAccess.KIND, user: access.login, action, public_key: SshAccess.oneLine(access.public_key) },
            null,
            SshAccess.TIMEOUT_SECS,
        );

        await access.forceFill({ job_id: job.id }).save();
    }

    /**
     * A key goes to a machine as the one line it is in authorized_keys: a stored key with a line
     * break in it is sent as its type and body only.
     *
     * @throws RuntimeException
     */
    static oneLine(key: string): string {
        if (!/[\x00-\x1F\x7F]/.test(key)) {
            return key;
        }
        // strtok($key, "\r\n"): the first line that isn't empty, or '' when there is none.
        const first = key.split(/[\r\n]+/).find((line) => line !== '') ?? '';
        const parsed = SshAccess.parseKey(first);
        if (parsed === null) {
            throw new RuntimeException('That key isn’t one ServerOS can send.');
        }

        return `${parsed.type} ${parsed.body}`;
    }

    /** Take keys off when their time is up or their person has left; stop waiting on silent machines. */
    async sweep(): Promise<{ ended: number; stale: number }> {
        let ended = 0;
        let stale = 0;

        const due = await MachineSshAccess.query()
            .scope('listed')
            .where((q) =>
                q
                    .where('expires_at', '<=', now())
                    .orWhere((left) =>
                        left
                            .where('external', false)
                            .where((q2) =>
                                q2
                                    .whereNull('user_id')
                                    .orWhereRaw(
                                        sql`not exists (select 1 from user_workspace where user_workspace.user_id = machine_ssh_access.user_id and user_workspace.workspace_id = machine_ssh_access.workspace_id)`,
                                    ),
                            ),
                    ),
            )
            .orderBy('id')
            .get();
        for (const access of due) {
            const reason = access.expires_at != null && access.expires_at.lte(now()) ? 'expired' : 'left';
            if (await this.end(access, reason)) {
                ended++;
            }
        }

        const waiting = await MachineSshAccess.query()
            .whereIn('state', [MachineSshAccess.ADDING, MachineSshAccess.REMOVING])
            .where('updated_at', '<', now().subMinutes(DaemonJob.STALE_AFTER_MINUTES))
            .get();
        for (const access of waiting) {
            const job = access.job_id == null ? null : await DaemonJob.query().find(access.job_id);
            if (job !== null && !job.isStale() && job.isActive()) {
                continue;
            }
            const machine = (await access.related<Machine>('machine'))!;
            const why = `${machine.name} didn’t answer, so ServerOS stopped waiting.`;
            await access
                .forceFill(
                    access.state === MachineSshAccess.ADDING
                        ? { state: MachineSshAccess.FAILED, error: why }
                        : { state: MachineSshAccess.ACTIVE, error: 'Couldn’t take the key off: ' + why },
                )
                .save();
            stale++;
        }

        return { ended, stale };
    }

    private async end(access: MachineSshAccess, reason: string): Promise<boolean> {
        if ([MachineSshAccess.ADDING, MachineSshAccess.REMOVING].includes(access.state)) {
            return false;
        }

        if (access.state === MachineSshAccess.ACTIVE) {
            let actor = await access.related<User | null>('decidedBy');
            if (actor === null) {
                const workspace = await access.related<Workspace>('workspace');
                actor = (await workspace!.related<User | null>('owner'))!;
            }
            try {
                await this.remove(access, actor);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                const why = 'Waiting to take the key off: ' + e.message;
                if (access.error !== why) {
                    await access.forceFill({ error: why }).save();
                }

                return false;
            }
        } else {
            await access.forceFill({ state: MachineSshAccess.REMOVED, removed_at: now() }).save();
        }

        await Activity.system(access.workspace_id, 'machine.ssh_access.end', await access.personName(), await access.related<Machine>('machine'), SshAccess.meta(access, { reason }));

        return true;
    }

    /** What the machine said about an add or remove ServerOS sent. */
    static async finished(job: DaemonJob): Promise<void> {
        const access = await MachineSshAccess.query().where('job_id', job.id).first();
        if (access === null || ![MachineSshAccess.ADDING, MachineSshAccess.REMOVING].includes(access.state)) return;
        const adding = access.state === MachineSshAccess.ADDING;

        if (job.state === 'succeeded') {
            await access
                .forceFill(adding ? { state: MachineSshAccess.ACTIVE, added_at: now(), error: null } : { state: MachineSshAccess.REMOVED, removed_at: access.removed_at ?? now(), error: null })
                .save();
            return;
        }

        const machine = await access.related<Machine>('machine');
        const why = SshAccess.failure(job, machine, access.login);
        if (adding) {
            await access.forceFill({ state: MachineSshAccess.FAILED, error: why }).save();
            await Activity.system(access.workspace_id, 'machine.ssh_access.failed', await access.personName(), machine, SshAccess.meta(access, { error: why }));
            return;
        }
        await access.forceFill({ state: MachineSshAccess.ACTIVE, error: 'Couldn’t take the key off: ' + why }).save();
    }

    private static failure(job: DaemonJob, machine: Machine, login: string): string {
        const error = job.error as Record<string, unknown> | null;
        const message = typeof error?.message === 'string' ? error.message : null;
        if (message !== null && message.includes('does not exist')) {
            return `There’s no ${login} user on ${machine.name} yet. Create it there with: sudo useradd -m -s /bin/bash ${login}`;
        }
        if (message !== null && message.includes('read-only')) return `${machine.name}’s daemon is in read-only mode, so it can’t change keys.`;
        if (message !== null) return [...message].slice(0, 400).join('');
        if (job.state === 'timed_out') return `${machine.name} didn’t finish in time.`;
        return `${machine.name} couldn’t change the key (${job.state}).`;
    }

    static meta(access: MachineSshAccess, extra: Record<string, unknown> = {}): Record<string, unknown> {
        const all: Record<string, unknown> = {
            access_id: access.id,
            login: access.login,
            fingerprint: access.fingerprint,
            external: access.isExternal() || null,
            ...extra,
        };
        return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== null && value !== undefined));
    }

    static async notify(to: Iterable<User> | User, access: MachineSshAccess, kind: SshAccessKind, by: User | null = null): Promise<void> {
        const list = Symbol.iterator in Object(to) ? [...(to as Iterable<User>)] : [to as User];
        const seen = new Set<number>();
        const people = list.filter((user) => user.id !== by?.id && !seen.has(user.id) && (seen.add(user.id), true));
        if (people.length > 0) await Notification.send(people, new SshAccessNotice(access, kind, by));
    }

    static async approvers(workspace: Workspace): Promise<User[]> {
        const members = await workspace.members().get();
        const out: User[] = [];
        for (const member of members) if (await SshAccess.canApprove(workspace, member)) out.push(member);
        return out;
    }

    static async tabUrl(machine: Machine): Promise<string> {
        return (await machine.related<Workspace>('workspace')).url(`/machines/${machine.id}/access`);
    }

    static async reviewUrl(access: MachineSshAccess): Promise<string> {
        return (await access.related<Workspace>('workspace')).url(`/machines/${access.machine_id}/access/${access.id}`);
    }

    static async view(workspace: Workspace, machine: Machine, viewer: User | null): Promise<Record<string, unknown>> {
        const canApprove = viewer !== null && (await SshAccess.canApprove(workspace, viewer));
        const members = await workspace.members().orderBy('name').get();
        const roles = new Map<number, string | null>();
        for (const member of members) {
            const role = WorkspaceRole.tryFrom(pivotRole(member));
            roles.set(member.id, role === null ? null : WorkspaceRole.label(role));
        }

        const rows = await MachineSshAccess.query()
            .where('machine_id', machine.id)
            .scope('listed')
            .with('user')
            .orderByRaw(sql`case when state = ${MachineSshAccess.REQUESTED} then 0 else 1 end`)
            .orderBy('id')
            .get();

        const facts = (machine.facts ?? {}) as Record<string, unknown>;
        const security = isAssoc(facts.security) ? facts.security : {};
        const ssh = isAssoc(security.ssh) ? security.ssh : null;
        const logins = isAssoc(security.logins) ? security.logins : null;
        const ports = ssh === null ? [] : toList(ssh.ports).filter((port): port is number => Number.isInteger(port));

        const activity = () => Activity.query().where('machine_id', machine.id).where('action', 'like', 'machine.ssh_access.%').latest('id');
        const last = await activity().first();
        const recent = await activity().where('created_at', '>=', now().subDays(SshAccess.HISTORY_DAYS)).limit(6).get();
        const accessIds = [...new Set(recent.map((a) => (a.meta ?? {}).access_id).filter((id) => phpTruthy(id)))];
        const people = new Map<string, MachineSshAccess>();
        if (accessIds.length > 0) {
            for (const access of await MachineSshAccess.query().whereIn('id', accessIds).with('user').get()) people.set(String(access.id), access);
        }

        return {
            canApprove,
            login: MachineSshAccess.LOGINS[0],
            logins: [...MachineSshAccess.LOGINS],
            address: filled(machine.ip_address) ? machine.ip_address : null,
            hostname: typeof facts.hostname === 'string' ? facts.hostname : machine.name,
            port: ports.length === 0 || ports.includes(22) ? null : ports[0],
            ssh:
                ssh === null
                    ? null
                    : {
                          passwords: typeof ssh.password_authentication === 'boolean' ? ssh.password_authentication : null,
                          keyboardInteractive: ssh.kbd_interactive_authentication === true && ssh.use_pam === true,
                          rootLogin: typeof ssh.permit_root_login === 'string' ? ssh.permit_root_login.toLowerCase() : null,
                          ports,
                      },
            signIns:
                logins === null
                    ? null
                    : {
                          failed: phpInt(logins.failed ?? 0),
                          sources: phpInt(logins.sources ?? 0),
                          root: phpInt(logins.root ?? 0),
                          password: phpInt(logins.accepted_password ?? 0),
                          hours: Math.max(1, Math.trunc(phpInt(logins.window_secs ?? 3600) / 3600)),
                      },
            people: await Promise.all(rows.map((access) => SshAccess.row(access, roles, viewer))),
            history: await Promise.all(recent.map((a) => SshAccess.event(a, people.get(String((a.meta ?? {}).access_id ?? 0)) ?? null))),
            lastChange: last === null ? null : { at: last.created_at!.toIso8601String(), by: last.actor_name ?? null },
            members: canApprove
                ? members.map((member) => ({
                      id: member.id,
                      name: member.name,
                      email: member.email,
                      avatar: member.avatar ?? null,
                      role: roles.get(member.id) ?? null,
                  }))
                : [],
            expiryDays: SshAccess.EXPIRY_DAYS,
        };
    }

    private static async row(access: MachineSshAccess, roles: Map<number, string | null>, viewer: User | null): Promise<Record<string, unknown>> {
        const user = await access.related<User | null>('user');
        return {
            id: access.id,
            state: access.state,
            name: await access.personName(),
            email: (await access.personEmail()) ?? null,
            avatar: user?.avatar ?? null,
            external: access.isExternal(),
            role: access.user_id === null ? null : (roles.get(access.user_id) ?? null),
            mine: viewer !== null && access.belongsToPerson(viewer),
            login: access.login,
            keyType: SshAccess.typeLabel(access.key_type),
            fingerprint: access.fingerprint,
            comment: access.key_comment,
            note: access.note,
            error: access.error,
            requestedAt: access.requested_at?.toIso8601String() ?? null,
            addedAt: access.added_at?.toIso8601String() ?? null,
            expiresAt: access.expires_at?.toIso8601String() ?? null,
        };
    }

    private static async event(activity: Activity, access: MachineSshAccess | null): Promise<Record<string, unknown>> {
        const meta = (activity.meta ?? {}) as Record<string, unknown>;
        const user = access === null ? null : await access.related<User | null>('user');
        return {
            id: activity.id,
            kind: activity.action.slice('machine.ssh_access.'.length),
            reason: meta.reason ?? null,
            at: activity.created_at!.toIso8601String(),
            person:
                access === null
                    ? { name: activity.subject, avatar: null, external: phpTruthy(meta.external ?? false) }
                    : { name: await access.personName(), avatar: user?.avatar ?? null, external: access.isExternal() },
            login: meta.login ?? null,
            by: activity.actor_name ?? null,
            fingerprint: meta.fingerprint ?? null,
            error: meta.error ?? null,
            count: meta.count ?? null,
        };
    }
}

function isAssoc(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}

function toList(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    if (value !== null && typeof value === 'object') return Object.values(value);
    if (value === null || value === undefined) return [];
    return [value];
}

function filled(value: unknown): boolean {
    return !(value === null || value === undefined || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0));
}

function phpTruthy(value: unknown): boolean {
    if (Array.isArray(value)) return value.length > 0;
    return !(value === null || value === undefined || value === false || value === 0 || value === '' || value === '0');
}

function phpInt(value: unknown): number {
    if (typeof value === 'number') return Math.trunc(value);
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'string') {
        const n = parseFloat(value);
        return Number.isNaN(n) ? 0 : Math.trunc(n);
    }
    return 0;
}
