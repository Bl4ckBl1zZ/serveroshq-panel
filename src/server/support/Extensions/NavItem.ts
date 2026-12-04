/** App\Support\Extensions\NavItem: a package's item in the workspace sidebar. */
import { __ } from '@/server/laravel/translator';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

export type NavItemVisible = (workspace: Workspace, user: User | null) => boolean | Promise<boolean>;

export class NavItem {
    static phpClass = 'App\\Support\\Extensions\\NavItem';

    readonly key: string;
    readonly label: string;
    readonly icon: string;
    readonly path: string;
    readonly group: string;
    readonly components: string[];
    readonly after: string | null;
    readonly visible: NavItemVisible | null;
    readonly before: string | null;

    constructor(args: { key: string; label: string; icon: string; path: string; group: string; components?: string[]; after?: string | null; visible?: NavItemVisible | null; before?: string | null }) {
        this.key = args.key;
        this.label = args.label;
        this.icon = args.icon;
        this.path = args.path;
        this.group = args.group;
        this.components = args.components ?? [];
        this.after = args.after ?? null;
        this.visible = args.visible ?? null;
        this.before = args.before ?? null;
    }

    async visibleTo(workspace: Workspace, user: User | null): Promise<boolean> {
        return this.visible === null || (await this.visible(workspace, user)) === true;
    }

    toArray(): { key: string; label: string; icon: string; path: string; group: string; components: string[]; after: string | null; before: string | null } {
        return {
            key: this.key,
            label: __(this.label),
            icon: this.icon,
            path: this.path,
            group: this.group,
            components: this.components,
            after: this.after,
            before: this.before,
        };
    }
}
