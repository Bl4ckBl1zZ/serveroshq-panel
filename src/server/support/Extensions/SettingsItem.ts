/** App\Support\Extensions\SettingsItem: a package's page in workspace settings. */
import { __ } from '@/server/laravel/translator';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

export type SettingsItemVisible = (workspace: Workspace, user: User | null) => boolean | Promise<boolean>;
export interface SettingsSection {
    label: string;
    anchor: string;
    keywords?: string;
}

export class SettingsItem {
    static phpClass = 'App\\Support\\Extensions\\SettingsItem';

    readonly key: string;
    readonly label: string;
    readonly icon: string;
    readonly path: string;
    readonly group: string;
    readonly component: string;
    readonly keywords: string;
    readonly sections: SettingsSection[];
    readonly visible: SettingsItemVisible | null;
    readonly description: string;

    constructor(args: {
        key: string;
        label: string;
        icon: string;
        path: string;
        group: string;
        component: string;
        keywords?: string;
        sections?: SettingsSection[];
        visible?: SettingsItemVisible | null;
        description?: string;
    }) {
        this.key = args.key;
        this.label = args.label;
        this.icon = args.icon;
        this.path = args.path;
        this.group = args.group;
        this.component = args.component;
        this.keywords = args.keywords ?? '';
        this.sections = args.sections ?? [];
        this.visible = args.visible ?? null;
        this.description = args.description ?? '';
    }

    async visibleTo(workspace: Workspace, user: User | null): Promise<boolean> {
        return this.visible === null || (await this.visible(workspace, user)) === true;
    }

    toArray(): {
        key: string;
        label: string;
        description: string;
        icon: string;
        path: string;
        group: string;
        component: string;
        keywords: string;
        sections: { label: string; anchor: string; keywords: string }[];
    } {
        return {
            key: this.key,
            label: __(this.label),
            description: this.description === '' ? '' : __(this.description),
            icon: this.icon,
            path: this.path,
            group: this.group,
            component: this.component,
            keywords: this.keywords,
            sections: this.sections.map((section) => ({ label: __(section.label), anchor: section.anchor, keywords: section.keywords ?? '' })),
        };
    }
}
