/** App\Support\Extensions\UpgradeLink: where a workspace goes to pick a plan (set by a billing package). */
import { route } from '@/server/http/router';
import { __ } from '@/server/laravel/translator';
import type { Workspace } from '@/server/models/Workspace';

export class UpgradeLink {
    static phpClass = 'App\\Support\\Extensions\\UpgradeLink';

    constructor(
        readonly label: string,
        readonly route: string,
    ) {}

    path(workspace: Workspace): string {
        return route(this.route, { workspace: workspace.slug }, false);
    }

    url(workspace: Workspace): string {
        return route(this.route, { workspace: workspace.slug });
    }

    toArray(workspace: Workspace): { href: string; label: string } {
        return { href: this.path(workspace), label: __(this.label) };
    }
}
