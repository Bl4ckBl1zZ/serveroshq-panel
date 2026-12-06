/**
 * App\Actions\Machines\CreateJoinCommand (app/Actions/Machines/CreateJoinCommand.php): the
 * one-time install command that joins a machine to a workspace (port/FACTS.md §2: a 64 hex
 * token, stored as its sha256, single use, 15 minutes by default).
 *
 *   const joined = await CreateJoinCommand.make().create(workspace, user, { replace: true });
 *   joined?.command   // curl -fsSL '<install_url>' | sudo bash -s -- --token='…' --panel='…' --releases='…'
 *
 * On a panel with its own certificate (DAEMON_PANEL_CA, support/PanelCa.ts) the command fetches
 * the panel's CA first, stops unless it matches the SHA-256 in the command, and only then trusts it.
 *
 * A package's own machine (hostedBy) joins without using the workspace's allowance, and can
 * join as a machine record that's already there (machine), keeping its history.
 * Null when the workspace is at its machine limit. Throws RuntimeException when the
 * installer isn't set up, the panel's CA isn't written yet, or for a machine, policy or tag
 * of another workspace.
 */
import { createHash, randomBytes } from 'node:crypto';
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { rtrim } from '@/server/laravel/php';
import { app } from '@/server/laravel/container';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import type { Machine } from '@/server/models/Machine';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import type { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { PanelCa } from '@/server/support/PanelCa';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

export interface JoinOptions {
    minutes?: number;
    replace?: boolean;
    policy?: MachinePolicy | null;
    /** Put on the machine as it joins. */
    tags?: Tag[];
    metadata?: { provider?: string; region?: string; tier?: string; tags?: number[] };
    hostedBy?: string | null;
    machine?: Machine | null;
}

export interface JoinCommand {
    command: string;
    token: string;
    enrolment: DaemonEnrolment;
}

/** escapeshellarg() on Linux. */
export function escapeshellarg(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** filter_var($url, FILTER_VALIDATE_URL): a scheme and a host, no spaces. */
export function validUrl(value: unknown): value is string {
    if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/?#]+[^\s]*$/.test(value)) return false;
    try {
        new URL(value);
        return true;
    } catch {
        return false;
    }
}

export class CreateJoinCommand {
    static readonly phpClass = 'App\\Actions\\Machines\\CreateJoinCommand';

    /** app(CreateJoinCommand::class). */
    static make(): CreateJoinCommand {
        return app.make<CreateJoinCommand>(CreateJoinCommand.phpClass, () => new CreateJoinCommand());
    }

    async create(workspace: Workspace, user: User, options: JoinOptions = {}): Promise<JoinCommand | null> {
        const { minutes = 15, replace = false, policy = null, tags = [], hostedBy = null, machine = null } = options;
        let metadata: Record<string, unknown> = { ...(options.metadata ?? {}) };
        if (!config('daemon.install_ready')) {
            throw new RuntimeException('The daemon release is not published yet. Connect machine will be available after the release and gateway are deployed.');
        }

        const installer = config<unknown>('daemon.install_url');
        const panel = config<unknown>('daemon.panel_url');
        const releases = config<unknown>('daemon.releases_url');
        if (!validUrl(installer) || !validUrl(panel) || !validUrl(releases)) {
            throw new RuntimeException('The daemon installer is not configured.');
        }
        if (PanelCa.configured() && PanelCa.pem() === null) {
            throw new RuntimeException('The panel’s own certificate isn’t ready yet. Try again in a minute.');
        }
        if (machine !== null && (machine.workspace_id !== workspace.id || machine.hosted_by == null || machine.hosted_by !== hostedBy)) {
            throw new RuntimeException('Only a package’s own machine can be joined as again.');
        }
        for (const chosen of [policy, ...tags]) {
            if (chosen !== null && chosen.workspace_id !== workspace.id) {
                throw new RuntimeException('That belongs to another workspace.');
            }
        }

        if (tags.length > 0) {
            metadata = { ...metadata, tags: [...new Set(tags.map((tag) => tag.id))] };
        }

        const created = await transaction(async (): Promise<[string, DaemonEnrolment] | null> => {
            const locked = await Workspace.query().lockForUpdate().findOrFail(workspace.id);
            if (replace) {
                await DaemonEnrolment.query()
                    .where('workspace_id', locked.id)
                    .where('user_id', user.id)
                    .whereNull('used_at')
                    .where('expires_at', '>', now())
                    .update({ expires_at: now() });
            }
            const unused = () => DaemonEnrolment.query().where('workspace_id', locked.id).whereNull('used_at').where('expires_at', '>', now());
            const limit = hostedBy === null ? locked.machineLimit() : null;
            const full = async (): Promise<boolean> => limit !== null && (await locked.countedMachines().count()) + (await unused().whereNull('hosted_by').count()) >= limit;
            if (await full()) {
                await unused().where('user_id', user.id).update({ expires_at: now() });
            }
            if (await full()) return null;

            const plain = randomBytes(32).toString('hex');
            const enrolment = await DaemonEnrolment.query().create({
                workspace_id: locked.id,
                user_id: user.id,
                impersonation_session_id: AuditContext.sessionId(),
                token_hash: createHash('sha256').update(plain).digest('hex'),
                expires_at: now().addMinutes(minutes),
                machine_policy_id: policy?.id ?? null,
                metadata: Object.keys(metadata).length === 0 ? null : metadata,
                hosted_by: hostedBy,
                machine_id: machine?.id ?? null,
            });

            return [plain, enrolment];
        });

        if (created === null) return null;
        const [token, enrolment] = created;

        return {
            command: CreateJoinCommand.command(token),
            token,
            enrolment,
        };
    }

    /** The one-line install command for an enrolment token. */
    static command(token: string): string {
        const installer = escapeshellarg(String(config('daemon.install_url') ?? ''));
        const panel = String(config('daemon.panel_url') ?? '');
        const args = `--token=${escapeshellarg(token)} --panel=${escapeshellarg(panel)} --releases=${escapeshellarg(String(config('daemon.releases_url') ?? ''))}`;
        const ca = PanelCa.pem();
        if (ca === null) {
            return `curl -fsSL ${installer} | sudo bash -s -- ${args}`;
        }

        // No public certificate to check the panel against: the command
        // fetches its CA, stops unless it matches this SHA-256, and only
        // then trusts it, for the script and (through it) the daemon.
        const hash = createHash('sha256').update(ca).digest('hex');

        return (
            `curl -fsSLk -o serveros-panel-ca.crt ${escapeshellarg(rtrim(panel, '/') + '/panel-ca.crt')}` +
            ` && echo ${escapeshellarg(hash + '  serveros-panel-ca.crt')} | sha256sum -c` +
            ` && curl -fsSL --cacert serveros-panel-ca.crt ${installer} | sudo bash -s -- ${args} --panel-ca-sha256=${hash}` +
            ' && rm -f serveros-panel-ca.crt'
        );
    }
}
