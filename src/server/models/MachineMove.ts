/**
 * App\Models\MachineMove (app/Models/MachineMove.php), table `machine_moves`.
 *
 * A move from one machine to another: of only its apps (mode apps, with
 * its apps and their copies), or of the whole machine (mode machine, with
 * its steps in `clone`: the step it's on and the job that step waits for,
 * what the destination's receiver and each copy said, every last copy and
 * every step putting it in place sent, the wait for the destination's
 * restart, whether the rows have swapped, and how a rollback or a cancel
 * clears up).
 */
import type { Carbon } from '@/server/laravel/carbon';
import type { Builder } from '@/server/orm/Builder';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { Machine } from './Machine';
import { MachineMoveApp } from './MachineMoveApp';
import { MachineMoveCopy } from './MachineMoveCopy';
import { User } from './User';
import { Workspace } from './Workspace';

export type CloneStats = { bytes: number | null; files: number | null; seconds: number | null };
export type CloneStart = { state: string; job: string | null; failed?: string[]; error?: string | null };
export type CloneDest = { state: string; jobs: string[]; error?: string | null };
export type CloneDomains = { tunnel: boolean; cloudflare: string[]; manual: string[] };

/** A machine move's steps (MachineClones). */
export type MoveClone = {
    step: string;
    job: string | null;
    finals: string[];
    applies: string[];
    swapped: boolean;
    receiver?: { user: string; staging: string | null; free_bytes: number | null };
    sent?: CloneStats;
    final?: CloneStats;
    boot_ts?: number | null;
    waiting_since?: string;
    wait_from?: string;
    rebooting?: boolean;
    to_name?: string;
    domains?: CloneDomains;
    back?: { start: CloneStart | null; dest: CloneDest | null };
    cleanup?: { state: string; job: string | null; tries: number };
};

/** A source container stopped for the switch-over, with the job that starts it on a rollback. */
export type MoveStopped = { key: string; job: string | null; start?: string | null; error?: string | null };
export type MoveQuieted = { key: string; job: string | null };
export type MoveHandover = { state: string; apps: Record<string, boolean>; hooks: number[]; docker_hub: number[] };
export type MovePort = { rule: string; state: string; job: string | null; error: string | null; left?: boolean };
export type MoveTunnel = { state: string; job: string | null; tries?: number; error?: string };

export interface MachineMoveAttributes {
    id: number;
    workspace_id: number;
    from_machine_id: number;
    to_machine_id: number;
    user_id: number | null;
    state: string;
    /** apps (deploys the apps ServerOS deployed and copies their data) or machine (copies everything, then the rows swap their hardware) */
    mode: string;
    /** a machine move's steps (MachineClones) */
    clone: MoveClone | null;
    active_from: number | null;
    round: number;
    error: string | null;
    private_key: string | null;
    public_key: string | null;
    host_key: string | null;
    receiver_state: string | null;
    receiver_job_id: string | null;
    receiver_tries: number;
    stopped: MoveStopped[] | null;
    destination_stopped: MoveQuieted[] | null;
    handover: MoveHandover | null;
    firewall: MovePort[] | null;
    tunnel: MoveTunnel | null;
    tunnel_token: string | null;
    switched_at: Carbon | null;
    finished_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MachineMove extends MachineMoveAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MachineMove extends Model {
    static override table = 'machine_moves';
    static override phpClass = 'App\\Models\\MachineMove';
    static override fillable = ['workspace_id', 'from_machine_id', 'to_machine_id', 'user_id', 'state', 'mode'];
    static override hidden = ['private_key', 'tunnel_token'];
    static override attributeDefaults = { mode: 'apps' };
    static override casts = {
        private_key: 'encrypted',
        tunnel_token: 'encrypted',
        stopped: 'array',
        destination_stopped: 'array',
        handover: 'array',
        firewall: 'array',
        tunnel: 'array',
        clone: 'array',
        switched_at: 'datetime',
        finished_at: 'datetime',
    } as const;

    /** States a machine can't start another move from, or be removed in. */
    static readonly ACTIVE = ['copying', 'ready', 'switching', 'switched', 'rolling_back', 'failed'] as const;

    protected static override booted(): void {
        // The unique active_from lets the database refuse a second move
        // from a machine, even when two starts race past every check.
        this.saving((move: MachineMove) => {
            move.active_from = move.isActive() ? move.from_machine_id : null;
            // The tunnel's token is kept only while the move may still need it.
            if (!move.isActive()) move.tunnel_token = null;
        });
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    from(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'from_machine_id', 'id');
    }

    to(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'to_machine_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    apps(): HasMany<MachineMoveApp> {
        return this.hasMany(MachineMoveApp, 'machine_move_id', 'id').orderBy('name');
    }

    /** The copies of all its apps (a hasManyThrough in PHP). */
    copies(): Builder<MachineMoveCopy> {
        return MachineMoveCopy.query().whereIn('machine_move_app_id', MachineMoveApp.query().where('machine_move_id', this.id).select('id'));
    }

    /** Whether it copies the whole machine, rather than only its apps. */
    whole(): boolean {
        return this.mode === 'machine';
    }

    isActive(): boolean {
        return (MachineMove.ACTIVE as readonly string[]).includes(this.state);
    }
}
