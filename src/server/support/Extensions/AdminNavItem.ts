/** App\Support\Extensions\AdminNavItem: a package's item in the admin sidebar. */
import { can } from '@/server/auth/gate';
import { InvalidArgumentException } from '@/server/models/exceptions';
import type { User } from '@/server/models/User';

export type AdminNavItemVisible = (user: User) => boolean | Promise<boolean>;

export class AdminNavItem {
    static phpClass = 'App\\Support\\Extensions\\AdminNavItem';

    static readonly GROUPS = ['home', 'customers', 'growth', 'content', 'platform', 'tools'] as const;

    readonly key: string;
    readonly label: string;
    readonly icon: string;
    readonly path: string;
    readonly group: string;
    readonly components: string[];
    readonly after: string | null;
    readonly before: string | null;
    readonly visible: AdminNavItemVisible | null;
    readonly badge: string | null;
    readonly external: boolean;

    constructor(args: {
        key: string;
        label: string;
        icon: string;
        path: string;
        group: string;
        components?: string[];
        after?: string | null;
        before?: string | null;
        visible?: AdminNavItemVisible | null;
        badge?: string | null;
        external?: boolean;
    }) {
        if (!(AdminNavItem.GROUPS as readonly string[]).includes(args.group)) {
            throw new InvalidArgumentException(`There's no admin sidebar group called ${args.group}.`);
        }
        this.key = args.key;
        this.label = args.label;
        this.icon = args.icon;
        this.path = args.path;
        this.group = args.group;
        this.components = args.components ?? [];
        this.after = args.after ?? null;
        this.before = args.before ?? null;
        this.visible = args.visible ?? null;
        this.badge = args.badge ?? null;
        this.external = args.external ?? false;
    }

    async visibleTo(user: User | null): Promise<boolean> {
        if (user === null) return false;
        return this.visible === null ? can(user, 'viewAdmin') : (await this.visible(user)) === true;
    }

    /** Items anchored before/after another go next to it once it is placed; the rest keep their order. */
    static arrange(items: AdminNavItem[]): AdminNavItem[] {
        const keys = items.map((item) => item.key);
        const anchor = (item: AdminNavItem): ['before' | 'after', string] | null => {
            if (item.before !== null && keys.includes(item.before)) return ['before', item.before];
            if (item.after !== null && keys.includes(item.after)) return ['after', item.after];
            return null;
        };
        const placed = items.filter((item) => anchor(item) === null);
        let waiting = items.filter((item) => anchor(item) !== null);
        let progress: boolean;
        do {
            progress = false;
            const still: AdminNavItem[] = [];
            for (const item of waiting) {
                const [side, key] = anchor(item)!;
                const at = placed.findIndex((p) => p.key === key);
                if (at === -1) {
                    still.push(item);
                    continue;
                }
                placed.splice(side === 'before' ? at : at + 1, 0, item);
                progress = true;
            }
            waiting = still;
        } while (progress && waiting.length > 0);
        return [...placed, ...waiting];
    }

    toArray(): { key: string; label: string; icon: string; href: string; components: string[]; badge: string | null; external: boolean } {
        return { key: this.key, label: this.label, icon: this.icon, href: this.path, components: this.components, badge: this.badge, external: this.external };
    }
}
