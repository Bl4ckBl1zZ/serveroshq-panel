/**
 * App\Models\WorkspaceStatusPage (app/Models/WorkspaceStatusPage.php), table `workspace_status_pages`.
 *
 * The workspace's one status page for its whole fleet. `machines` null covers every
 * machine; otherwise the listed ids plus machines with any of `tags`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { publicStorageUrl } from './seams';
import { Machine } from './Machine';
import { Monitor } from './Monitor';
import type { Tag } from './Tag';
import { Cache } from '@/server/laravel/cache';
import { Storage } from '@/server/storage';
import type { BelongsTo, MorphMany } from '@/server/orm/relations';
import { StatusSubscriber } from './StatusSubscriber';
import { Workspace } from './Workspace';

/** HasStatusBranding::BRANDING_IMAGES: upload kind -> column. */
const BRANDING_IMAGES = { icon: 'icon_path', favicon: 'favicon_path' } as const;


/** CustomDomains::CACHE_KEY: the custom-domain map CustomDomains::forget() drops (Cache::memo()). */
const CUSTOM_DOMAINS_CACHE_KEY = 'workspace-domains:map:v1';
export interface WorkspaceStatusPageAttributes {
    id: number;
    workspace_id: number;
    slug: string;
    enabled: boolean;
    public: boolean;
    title: string | null;
    description: string | null;
    notice: string | null;
    notice_kind: string | null;
    show_uptime: boolean;
    machines: number[] | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    monitors: number[] | null;
    new_machines: string;
    layout: { sections?: { name: string; components: string[] }[]; headings?: Record<string, string>; order?: number[] } | null;
    page_title: string | null;
    icon_path: string | null;
    favicon_path: string | null;
    /** machines with any of these tags are covered too, including ones tagged later */
    tags: number[] | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceStatusPage extends WorkspaceStatusPageAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceStatusPage extends Model {
    static override table = 'workspace_status_pages';
    static override phpClass = 'App\\Models\\WorkspaceStatusPage';
    static override guarded = ['id', 'workspace_id'];
    static override casts = {
        enabled: 'boolean',
        public: 'boolean',
        show_uptime: 'boolean',
        machines: 'array',
        monitors: 'array',
        tags: 'array',
        layout: 'array',
    } as const;

    protected static override booted(): void {
        this.updated(async (page: WorkspaceStatusPage) => {
            if (page.wasChanged('slug')) await Cache.memo().forget(CUSTOM_DOMAINS_CACHE_KEY);
        });
        // HasStatusBranding::bootHasStatusBranding
        this.deleted(async (workspaceStatusPage: WorkspaceStatusPage) => {
            for (const column of Object.values(BRANDING_IMAGES)) {
                const path = workspaceStatusPage.getAttribute(column);
                if (path !== null && path !== undefined) await Storage.disk('public').delete(String(path));
            }
        });
    }

    // ---- HasStatusBranding (app/Models/Concerns/HasStatusBranding.php)

    static readonly BRANDING_IMAGES = BRANDING_IMAGES;

    iconUrl(): string | null {
        return this.icon_path == null ? null : publicStorageUrl(this.icon_path);
    }

    faviconUrl(): string | null {
        return this.favicon_path == null ? null : publicStorageUrl(this.favicon_path);
    }

    /** HasStatusBranding::storeBrandingImage(): saves an uploaded icon or favicon, replacing the previous one. */
    async storeBrandingImage(kind: keyof typeof BRANDING_IMAGES, file: import('@/server/http/Request').UploadedFile): Promise<void> {
        const { storeBrandingImage } = await import('@/server/support/StatusPages/branding');
        await storeBrandingImage(this, BRANDING_IMAGES[kind], file);
    }

    /** Removes the uploaded icon or favicon: false when there was none. */
    async removeBrandingImage(kind: keyof typeof BRANDING_IMAGES): Promise<boolean> {
        const column = BRANDING_IMAGES[kind];
        const current = this.getAttribute(column);
        if (current === null || current === undefined) return false;
        await Storage.disk('public').delete(String(current));
        await this.forceFill({ [column]: null }).save();
        return true;
    }

    static brandingImageRules(kind: string): string[] {
        return kind === 'favicon'
            ? ['required', 'file', 'mimes:png,ico,jpg,jpeg,webp,gif', 'max:1024']
            : ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:2048', 'dimensions:max_width=4000,max_height=4000'];
    }

    subscribers(): MorphMany<StatusSubscriber> {
        return this.morphMany(StatusSubscriber, 'subscribable', 'subscribable_type', 'subscribable_id', 'id');
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    /** Async: reads the `workspace` relation. */
    async live(): Promise<boolean> {
        if (!this.enabled) return false;
        const workspace = await this.related<Workspace>('workspace');
        return workspace.hasFleetStatusPage();
    }

    /** Async: reads the machine's `tags` (HasTags::tagIds). */
    async covers(machine: Machine): Promise<boolean> {
        if (machine.workspace_id !== this.workspace_id) return false;
        const machines = this.machines;
        if (machines === null || machines === undefined || machines.includes(machine.id)) return true;
        const wanted = (this.tags ?? []).map(String);
        const tagIds = (await machine.related<Tag[]>('tags')).map((tag) => tag.id);
        return tagIds.some((id) => wanted.includes(String(id)));
    }

    async standaloneMonitors(): Promise<Monitor[]> {
        const monitors = this.monitors;
        if (monitors === null || monitors === undefined || monitors.length === 0) return [];

        return Monitor.query().where('workspace_id', this.workspace_id).whereNull('machine_id').where('paused', false).whereIn('id', monitors).orderBy('name').get();
    }

    async coveredMachines(): Promise<Machine[]> {
        const workspace = await this.related<Workspace>('workspace');
        const machines = this.machines ?? null;
        const tags = this.tags ?? [];

        return workspace
            .machines()
            .whereNotNull('uid')
            .when(machines !== null, (q) => q.where((w) => w.whereIn('id', machines ?? []).orWhereHas('tags', (t) => t.whereIn('tags.id', tags))))
            .with('statusPage', 'serviceGroups', 'workspace')
            .orderBy('name')
            .get();
    }
}
