/**
 * App\Models\WorkspaceEmailDomain (app/Models/WorkspaceEmailDomain.php), table `workspace_email_domains`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Str } from '@/server/laravel/str';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';

export interface WorkspaceEmailDomainAttributes {
    id: number;
    workspace_id: number;
    domain: string;
    token: string;
    verified_at: Carbon | null;
    checked_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceEmailDomain extends WorkspaceEmailDomainAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceEmailDomain extends Model {
    static override table = 'workspace_email_domains';
    static override phpClass = 'App\\Models\\WorkspaceEmailDomain';
    static override fillable = ['domain'];
    static override casts = {
        verified_at: 'datetime',
        checked_at: 'datetime',
    } as const;

    static readonly RECORD_PREFIX = '_serveros-verify';
    static readonly VALUE_PREFIX = 'serveros-domain-verification=';

    protected static override booted(): void {
        this.creating((domain: WorkspaceEmailDomain) => {
            domain.token = domain.token || Str.lower(Str.random(32));
        });
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    isVerified(): boolean {
        return this.verified_at !== null;
    }

    recordName(): string {
        return `${WorkspaceEmailDomain.RECORD_PREFIX}.${this.domain}`;
    }

    recordValue(): string {
        return `${WorkspaceEmailDomain.VALUE_PREFIX}${this.token}`;
    }

    /** Another workspace has verified the same domain. */
    async verifiedElsewhere(): Promise<boolean> {
        return WorkspaceEmailDomain.query().where('domain', this.domain).whereNotNull('verified_at').where('workspace_id', '!=', this.workspace_id).exists();
    }

    toPageProps(): { id: number; domain: string; verified: boolean; verifiedAt: string | null; checkedAt: string | null; record: { name: string; value: string } } {
        return {
            id: this.id,
            domain: this.domain,
            verified: this.isVerified(),
            verifiedAt: this.verified_at?.toIso8601String() ?? null,
            checkedAt: this.checked_at?.toIso8601String() ?? null,
            record: { name: this.recordName(), value: this.recordValue() },
        };
    }
}
