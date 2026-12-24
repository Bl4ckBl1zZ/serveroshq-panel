/**
 * App\Models\MachinePolicy (app/Models/MachinePolicy.php), table `machine_policies`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { Machine } from './Machine';
import { Workspace } from './Workspace';

export type MachinePolicyPreset = Readonly<Record<string, boolean | string | null>>;

export interface MachinePolicySettings {
    discovery: boolean;
    logs: boolean;
    log_ip_masking: string;
    security_watch: boolean;
    error_reports: boolean;
    status_page_new: boolean;
    docker_cleanup: boolean;
    updates: string;
    pinned_version: string | null;
}

export interface MachinePolicyDaemonSettings {
    discovery: boolean;
    logs: boolean;
    log_ip_masking: string;
    security_watch: boolean;
    error_reports: boolean;
    updates_automatic: boolean;
    pinned_version: string | null;
}

export interface MachinePolicyAttributes {
    id: number;
    workspace_id: number;
    name: string;
    is_default: boolean;
    discovery: boolean;
    logs: boolean;
    log_ip_masking: string;
    security_watch: boolean;
    status_page_new: boolean;
    updates: string;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    pinned_version: string | null;
    /** services an automatic install mustn't restart, on every machine that follows it */
    protected_services: string[] | null;
    /** rules: provider, region or tier by value, or tag by its id */
    applies_to: { field: string; value: string }[] | null;
    error_reports: boolean;
    /** whether Docker clean-up may run on the machines that follow it */
    docker_cleanup: boolean;
    /** ruled policies are tried in this order; the first that matches a machine wins */
    position: number;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MachinePolicy extends MachinePolicyAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MachinePolicy extends Model {
    static override table = 'machine_policies';
    static override phpClass = 'App\\Models\\MachinePolicy';
    static override guarded = ['id', 'workspace_id'];
    static override casts = {
        is_default: 'boolean',
        discovery: 'boolean',
        logs: 'boolean',
        security_watch: 'boolean',
        error_reports: 'boolean',
        status_page_new: 'boolean',
        docker_cleanup: 'boolean',
        applies_to: 'array',
        protected_services: 'array',
        position: 'integer',
    } as const;
    static override attributeDefaults = {
        is_default: false,
        discovery: true,
        logs: true,
        log_ip_masking: 'off',
        security_watch: true,
        error_reports: true,
        status_page_new: false,
        docker_cleanup: true,
        updates: 'automatic',
    };

    static readonly MASKING = ['off', 'partial', 'hash'] as const;
    static readonly UPDATES = ['automatic', 'approve', 'pinned'] as const;
    static readonly SETTINGS = ['discovery', 'logs', 'log_ip_masking', 'security_watch', 'error_reports', 'status_page_new', 'docker_cleanup', 'updates'] as const;
    static readonly PRESETS = { own: { discovery: true, logs: true, log_ip_masking: 'off', security_watch: true, error_reports: true, status_page_new: false, docker_cleanup: true, updates: 'automatic', pinned_version: null }, agency: { discovery: true, logs: true, log_ip_masking: 'off', security_watch: true, error_reports: true, status_page_new: false, docker_cleanup: true, updates: 'automatic', pinned_version: null }, hosting: { discovery: true, logs: false, log_ip_masking: 'partial', security_watch: true, error_reports: true, status_page_new: false, docker_cleanup: true, updates: 'approve', pinned_version: null }, exploring: { discovery: true, logs: true, log_ip_masking: 'off', security_watch: true, error_reports: true, status_page_new: false, docker_cleanup: true, updates: 'automatic', pinned_version: null } } as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    machines(): HasMany<Machine> {
        return this.hasMany(Machine, 'machine_policy_id', 'id');
    }

    static preset(segment: string | null): MachinePolicyPreset {
        const presets = MachinePolicy.PRESETS as Record<string, MachinePolicyPreset>;
        return (segment !== null ? presets[segment] : undefined) ?? presets.own;
    }

    settings(): MachinePolicySettings {
        return {
            discovery: this.discovery,
            logs: this.logs,
            log_ip_masking: this.log_ip_masking,
            security_watch: this.security_watch,
            error_reports: this.error_reports,
            status_page_new: this.status_page_new,
            docker_cleanup: this.docker_cleanup,
            updates: this.updates,
            pinned_version: this.updates === 'pinned' ? this.pinned_version : null,
        };
    }

    toDaemon(): MachinePolicyDaemonSettings {
        return {
            discovery: this.discovery,
            logs: this.logs,
            log_ip_masking: this.log_ip_masking,
            security_watch: this.security_watch,
            error_reports: this.error_reports,
            updates_automatic: this.updates === 'automatic',
            pinned_version: this.updates === 'pinned' ? this.pinned_version : null,
        };
    }

    /** MachinePolicy::appliesTo(): any of its rules matches the machine (MachineMetadata::matches). */
    async appliesTo(machine: Machine): Promise<boolean> {
        const { MachineMetadata } = await import('@/server/support/Machines/MachineMetadata');
        for (const rule of (this.applies_to ?? []) as { field: string; value: string }[]) {
            if (await MachineMetadata.matches(machine, rule.field, rule.value)) return true;
        }
        return false;
    }

    toPageProps(): Record<string, unknown> {
        return {
            id: this.id,
            name: this.name,
            isDefault: this.is_default,
            ...this.settings(),
            appliesTo: this.applies_to ?? [],
            protectedServices: this.protected_services ?? [],
            position: this.position,
        };
    }
}
