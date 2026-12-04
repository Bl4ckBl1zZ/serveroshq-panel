/**
 * App\Support\Theme\ThemeSharing (app/Support/Theme/ThemeSharing.php): dashboard themes shared
 * by link, with copies of their images, and adding one to a workspace as a draft.
 *
 *   const share = await themeSharing().share(workspace, user, 'Night', css);
 *   await themeSharing().import(ThemeSharing.find(link)!, workspace, user);
 */
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { InvalidArgumentException } from '@/server/models/exceptions';
import { ThemeShare } from '@/server/models/ThemeShare';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Storage } from '@/server/storage';
import { DashboardTheme, dashboardTheme } from './DashboardTheme';
import { ThemeCss } from './ThemeCss';

/** preg_replace_callback with an async callback. */
async function replaceAsync(text: string, pattern: RegExp, fn: (m: RegExpExecArray) => Promise<string>): Promise<string> {
    let out = '';
    let last = 0;
    for (const m of text.matchAll(pattern)) {
        out += text.slice(last, m.index) + (await fn(m as unknown as RegExpExecArray));
        last = m.index! + m[0].length;
    }
    return out + text.slice(last);
}

function quote(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\#-]/g, '\\$&');
}

export class ThemeSharing {
    static phpClass = 'App\\Support\\Theme\\ThemeSharing';
    static readonly MAX_SHARES = 50;

    constructor(private readonly theme: DashboardTheme = dashboardTheme()) {}

    /** Throws InvalidArgumentException when the CSS can't be used or there are too many links. */
    async share(workspace: Workspace, user: User, name: string, css: string): Promise<ThemeShare> {
        let text = css.replaceAll('\r\n', '\n').trim() + '\n';
        if (text.trim() === '') throw new InvalidArgumentException('There’s no theme to share yet. Pick a template or write some CSS first.');
        const problem = ThemeCss.problem(text);
        if (problem !== null) throw new InvalidArgumentException(problem);
        if ((await ThemeShare.query().where('workspace_id', workspace.id).count()) >= ThemeSharing.MAX_SHARES) {
            throw new InvalidArgumentException(`A workspace can have up to ${ThemeSharing.MAX_SHARES} theme links. Stop sharing an old one first.`);
        }

        const token = Str.random(12).toLowerCase();
        const disk = Storage.disk('public');
        text = await replaceAsync(text, /(?:https?:\/\/[a-z0-9.:-]+)?\/storage\/workspace-themes\/(\d+)\/([A-Za-z0-9._-]+)/gi, async (m) => {
            const from = `workspace-themes/${m[1]}/${m[2]}`;
            const to = `theme-shares/${token}/${m[2]}`;
            if (!disk.exists(from)) return m[0];
            if (!disk.exists(to)) await disk.copy(from, to);
            return DashboardTheme.imageUrl(to);
        });

        const share = new ThemeShare({ token, name, css: text, user_id: user.id });
        share.workspace().associate(workspace);
        await share.save();
        await Activity.record(workspace, 'workspace.theme_share', name, null, user);

        return share;
    }

    /** Adds a shared theme to a workspace as the person's draft, with copies of its images. */
    async import(share: ThemeShare, workspace: Workspace, user: User): Promise<void> {
        const disk = Storage.disk('public');
        const folder = DashboardTheme.imageFolder(workspace);
        let room = DashboardTheme.MAX_IMAGES - disk.files(folder).length;

        const pattern = new RegExp(`(?:https?://[a-z0-9.:-]+)?/storage/theme-shares/${quote(share.token)}/([A-Za-z0-9._-]+)`, 'gi');
        const css = await replaceAsync(share.css, pattern, async (m) => {
            const from = `theme-shares/${share.token}/${m[1]}`;
            if (room <= 0 || !disk.exists(from)) return m[0];
            const dot = m[1].lastIndexOf('.');
            const stem = dot === -1 ? m[1] : m[1].slice(0, dot);
            const extension = dot === -1 ? '' : m[1].slice(dot + 1);
            const to = `${folder}/${stem}-${Str.random(4).toLowerCase()}.${extension}`;
            await disk.copy(from, to);
            room--;
            return DashboardTheme.imageUrl(to);
        });

        await this.theme.saveDraft(workspace, user, css);
        await share.increment('imports');
        await Activity.record(workspace, 'workspace.theme_import', share.name, null, user);
    }

    async stop(share: ThemeShare, user: User): Promise<void> {
        await Storage.disk('public').deleteDirectory(`theme-shares/${share.token}`);
        await share.delete();
        await Activity.record(share.workspace_id, 'workspace.theme_unshare', share.name, null, user);
    }

    /** The share a pasted link (or bare code) points at. */
    static async find(link: string): Promise<ThemeShare | null> {
        const text = link.trim();
        const m = /\/themes\/([A-Za-z0-9]{8,32})(?:[/?#]|$)/.exec(text);
        const token = m ? m[1] : /^[A-Za-z0-9]{8,32}$/.test(text) ? text : null;
        return token === null ? null : ThemeShare.query().where('token', token.toLowerCase()).first();
    }
}

/** app(ThemeSharing::class). */
export function themeSharing(): ThemeSharing {
    return new ThemeSharing();
}
