/**
 * App\Models\StatusPage (app/Models/StatusPage.php), table `status_pages`.
 *
 * A machine's public status page. `uptime` keeps, per 'Y-m-d' day, how many
 * snapshot batches ran and per service [batches seen running, first batch], with
 * the last running list and a one-batch grace for services that just stopped.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { now } from '@/server/laravel/clock';
import { publicStorageUrl } from './seams';
import { WorkspaceDomain } from './WorkspaceDomain';
import type { Workspace } from './Workspace';
import { Cache } from '@/server/laravel/cache';
import { Storage } from '@/server/storage';
import type { BelongsTo, MorphMany } from '@/server/orm/relations';
import { Machine } from './Machine';
import { StatusSubscriber } from './StatusSubscriber';

/** HasStatusBranding::BRANDING_IMAGES: upload kind -> column. */
const BRANDING_IMAGES = { icon: 'icon_path', favicon: 'favicon_path' } as const;

type UptimeDay = { batches: number; services: Record<string, [number, number]>; last?: string[]; grace?: string[] };

/** A PHP array read back from JSON: a list becomes an object keyed by index. */
function phpArrayToObject<T>(value: unknown): Record<string, T> {
    if (Array.isArray(value)) return Object.fromEntries(value.entries()) as Record<string, T>;
    return value !== null && typeof value === 'object' ? { ...(value as Record<string, T>) } : {};
}


/** CustomDomains::CACHE_KEY: the custom-domain map CustomDomains::forget() drops (Cache::memo()). */
const CUSTOM_DOMAINS_CACHE_KEY = 'workspace-domains:map:v1';
export interface StatusPageAttributes {
    id: number;
    machine_id: number;
    slug: string;
    enabled: boolean;
    public: boolean;
    title: string | null;
    description: string | null;
    services: Record<string, { shown?: boolean; label?: string | null; quiet?: boolean; section?: string }> | null;
    include_new: boolean;
    show_uptime: boolean;
    notice: string | null;
    notice_kind: string | null;
    uptime: Record<string, { batches: number; services: Record<string, [number, number]>; last?: string[]; grace?: string[] }> | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    page_title: string | null;
    icon_path: string | null;
    favicon_path: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface StatusPage extends StatusPageAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class StatusPage extends Model {
    static override table = 'status_pages';
    static override phpClass = 'App\\Models\\StatusPage';
    static override guarded = ['id', 'machine_id', 'uptime'];
    static override casts = {
        enabled: 'boolean',
        public: 'boolean',
        include_new: 'boolean',
        show_uptime: 'boolean',
        services: 'array',
        uptime: 'array',
    } as const;

    static readonly NOTICE_KINDS = ['info', 'maintenance', 'incident'] as const;
    static readonly UPTIME_DAYS = 90;

    protected static override booted(): void {
        this.updated(async (page: StatusPage) => {
            if (page.wasChanged('slug')) {
                const workspaceId = await Machine.query().whereKey(page.machine_id).value('workspace_id');
                await WorkspaceDomain.query().where('workspace_id', workspaceId).where('status_page_slug', page.getOriginal('slug')).update({ status_page_slug: page.slug });
                await Cache.memo().forget(CUSTOM_DOMAINS_CACHE_KEY);
            }
        });
        // HasStatusBranding::bootHasStatusBranding
        this.deleted(async (statusPage: StatusPage) => {
            for (const column of Object.values(BRANDING_IMAGES)) {
                const path = statusPage.getAttribute(column);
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

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    /** StatusPage::draftFor() (ported by fleet-core): an unsaved, switched-off page for the machine. */
    static async draftFor(machine: Machine): Promise<StatusPage> {
        const { Str } = await import('@/server/laravel/str');
        const { WorkspaceStatusPage } = await import('./WorkspaceStatusPage');
        const { MachinePolicies } = await import('@/server/support/Machines/MachinePolicies');
        const base = Str.slug(machine.name) || 'status';
        let slug = base;
        while ((await StatusPage.query().where('slug', slug).exists()) || (await WorkspaceStatusPage.query().where('slug', slug).exists())) {
            slug = `${base}-${Str.lower(Str.random(4))}`;
        }
        const includeNew = (await MachinePolicies.for(machine)).status_page_new;
        const page = new StatusPage({ slug, enabled: false, public: true, include_new: includeNew, show_uptime: true });
        page.machine_id = machine.id;
        page.setRelation('machine', machine);

        return page;
    }

    /**
     * StatusPage::recordingFor() (ported by fleet-core: the gateway records each service
     * snapshot on it): the machine's live page, or a draft one when the fleet page covers it.
     */
    static async recordingFor(machine: Machine): Promise<StatusPage | null> {
        let page = await machine.related<StatusPage | null>('statusPage');
        if (page !== null && (await page.live())) return page;

        const workspace = await machine.related<Workspace>('workspace');
        const fleet = await workspace.related<import('./WorkspaceStatusPage').WorkspaceStatusPage | null>('fleetStatusPage');
        if (fleet === null || !(await fleet.live()) || !(await fleet.covers(machine))) return null;

        if (page === null) {
            page = await StatusPage.draftFor(machine);
            await page.save();
            machine.setRelation('statusPage', page);
        }

        return page;
    }

    /** Async: reads `machine.workspace`. */
    async live(): Promise<boolean> {
        if (!this.enabled) return false;
        const machine = await this.related<Machine>('machine');
        const workspace = await machine.related<Workspace>('workspace');
        return workspace.hasStatusPages();
    }

    async recordSnapshot(running: string[], at: Carbon | null = null): Promise<void> {
        const day = (at ?? now()).toDateString();
        const uptime = phpArrayToObject<UptimeDay>(this.uptime);
        const stored = uptime[day];
        const today: UptimeDay = stored ? { ...stored, services: phpArrayToObject<[number, number]>(stored.services) } : { batches: 0, services: {} };
        const keys = Object.keys(uptime);
        const lastKey = keys[keys.length - 1];
        const before = today.last ?? (lastKey !== undefined && lastKey < day ? (uptime[lastKey].last ?? []) : []);
        const credited = today.grace ?? [];
        today.batches++;

        for (const key of credited.filter((k) => !running.includes(k))) {
            const entry = today.services[key];
            if (entry !== undefined && entry[0] > 0) today.services[key] = [entry[0] - 1, entry[1]];
        }

        const grace = before.filter((k) => !running.includes(k) && !credited.includes(k));
        for (const key of [...running, ...grace]) {
            const [seen, first] = today.services[key] ?? [0, today.batches];
            today.services[key] = [seen + 1, first];
        }

        today.last = running;
        today.grace = grace;
        uptime[day] = today;

        const kept = Object.keys(uptime).sort().slice(-StatusPage.UPTIME_DAYS);
        this.uptime = Object.fromEntries(kept.map((k) => [k, uptime[k]]));
        await this.saveQuietly();
    }
}
