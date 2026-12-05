/**
 * App\Support\Theme\DashboardTheme (app/Support/Theme/DashboardTheme.php): a workspace's
 * custom dashboard CSS: what every workspace page shares, the person's draft, publishing
 * it, and the images uploaded for themes.
 *
 *   await dashboardTheme().saveDraft(workspace, user, css);   // throws InvalidArgumentException
 *   await dashboardTheme().publish(workspace, user);          // false when there's no draft
 */
import type { Request, UploadedFile } from '@/server/http/Request';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { parseUrlHost } from '@/server/laravel/php';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { InvalidArgumentException } from '@/server/models/exceptions';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Storage } from '@/server/storage';
import { ThemeCss } from './ThemeCss';

export interface ThemeImage {
    name: string;
    url: string;
    size: number;
}

/** The extension for a PNG, JPEG, GIF, WebP or AVIF, by its signature; null for anything else. */
function imageExtension(bytes: Uint8Array): string | null {
    const b = Buffer.from(bytes);
    if (b.length < 12) return null;
    if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
    if (b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a') return 'gif';
    if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
    if (b.subarray(4, 8).toString('latin1') === 'ftyp' && ['avif', 'avis'].includes(b.subarray(8, 12).toString('latin1'))) return 'avif';
    return null;
}

/** getimagesizefromstring() !== false: a PNG, JPEG, GIF, WebP or AVIF by its signature. */
function looksLikeImage(bytes: Uint8Array): boolean {
    return imageExtension(bytes) !== null;
}

export interface SharedTheme {
    css: string | null;
    draft: boolean;
    published: boolean;
    off: boolean;
    settingsUrl: string;
}

export class DashboardTheme {
    static phpClass = 'App\\Support\\Theme\\DashboardTheme';

    static readonly MAX_IMAGES = 20;
    static readonly IMAGE_TYPES = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'];
    /** Turns custom CSS off in this browser session, so a theme that breaks the page can still be fixed. */
    static readonly OFF_SESSION = 'dashboard_theme_off';

    shared(workspace: Workspace, user: User | null, req: Request): SharedTheme {
        const theme = req.query.theme;
        if (req.hasSession() && (theme === 'off' || theme === 'on')) {
            req.session().put(DashboardTheme.OFF_SESSION, theme === 'off');
        }
        const off = req.hasSession() && req.session().get(DashboardTheme.OFF_SESSION) === true;
        const draft = this.draftOf(workspace, user) !== null;

        return {
            css: off ? null : DashboardTheme.nonEmpty(draft ? (workspace.theme_draft_css ?? null) : (workspace.theme_css ?? null)),
            draft,
            published: workspace.theme_css != null,
            off,
            settingsUrl: workspace.url() + '/settings/theme',
        };
    }

    /** The person's unpublished CSS, or null when they have no draft. */
    draftOf(workspace: Workspace, user: User | null): string | null {
        return user !== null && workspace.theme_draft_user_id === user.getKey() ? (workspace.theme_draft_css ?? null) : null;
    }

    /** What the person is editing: their draft, or the published CSS when they have none. */
    editing(workspace: Workspace, user: User | null): string {
        return this.draftOf(workspace, user) ?? workspace.theme_css ?? '';
    }

    /** Throws InvalidArgumentException when the CSS can't be used. */
    async saveDraft(workspace: Workspace, user: User, css: string): Promise<void> {
        const clean = DashboardTheme.normalise(css);
        const problem = ThemeCss.problem(clean);
        if (problem !== null) throw new InvalidArgumentException(problem);

        await workspace.forceFill({ theme_draft_css: clean, theme_draft_user_id: user.id }).save();
    }

    /** Shows the person's draft to everyone. False when they have no draft. */
    async publish(workspace: Workspace, user: User, via = 'dashboard'): Promise<boolean> {
        const draft = this.draftOf(workspace, user);
        if (draft === null) return false;
        const problem = ThemeCss.problem(draft);
        if (problem !== null) throw new InvalidArgumentException(problem);

        const css = DashboardTheme.nonEmpty(draft);
        await workspace.forceFill({ theme_css: css, theme_draft_css: null, theme_draft_user_id: null, theme_published_at: now() }).save();
        await Activity.record(workspace, css === null ? 'workspace.theme_off' : 'workspace.theme_publish', null, null, user, { via });

        return true;
    }

    async discardDraft(workspace: Workspace, user: User): Promise<boolean> {
        if (this.draftOf(workspace, user) === null) return false;
        await workspace.forceFill({ theme_draft_css: null, theme_draft_user_id: null }).save();
        return true;
    }

    /** Goes back to the standard look for everyone. False when no theme was published. */
    async turnOff(workspace: Workspace, user: User): Promise<boolean> {
        if (workspace.theme_css === null || workspace.theme_css === undefined) return false;
        await workspace.forceFill({ theme_css: null, theme_published_at: now() }).save();
        await Activity.record(workspace, 'workspace.theme_off', null, null, user);
        return true;
    }

    /** Images uploaded for the theme, newest first. */
    images(workspace: Workspace): ThemeImage[] {
        const disk = Storage.disk('public');
        const images = disk.files(DashboardTheme.imageFolder(workspace)).map((p) => ({
            name: p.slice(p.lastIndexOf('/') + 1),
            url: DashboardTheme.imageUrl(p),
            size: disk.size(p),
            at: disk.lastModified(p),
        }));
        images.sort((a, b) => b.at - a.at);
        return images.map(({ name, url, size }) => ({ name, url, size }));
    }

    /** Throws InvalidArgumentException when the workspace has too many images. */
    async addImage(workspace: Workspace, user: User, file: UploadedFile): Promise<ThemeImage> {
        if (Storage.disk('public').files(DashboardTheme.imageFolder(workspace)).length >= DashboardTheme.MAX_IMAGES) {
            throw new InvalidArgumentException(`Themes can have up to ${DashboardTheme.MAX_IMAGES} images. Delete one first.`);
        }

        // The extension comes from the file's content, never its name, so it can't be stored as .html or .svg.
        const bytes = new Uint8Array(await file.arrayBuffer());
        const sniffed = imageExtension(bytes);
        if (sniffed === null) {
            throw new InvalidArgumentException('That image can’t be used. Themes take PNG, JPEG, WebP, GIF or AVIF up to 5 MB.');
        }
        const extension = sniffed === 'jpg' && file.extension().toLowerCase() === 'jpeg' ? 'jpeg' : sniffed;
        const base = file.name.includes('.') ? file.name.slice(0, file.name.lastIndexOf('.')) : file.name;
        const stem = Str.limit(Str.slug(base), 40, '') || 'image';
        const name = `${stem}-${Str.random(6).toLowerCase()}.${extension}`;
        const p = `${DashboardTheme.imageFolder(workspace)}/${name}`;
        await Storage.disk('public').put(p, bytes);
        await Activity.record(workspace, 'workspace.theme_image', name, null, user);

        return { name, url: DashboardTheme.imageUrl(p), size: Math.trunc(file.size) };
    }

    /** Throws InvalidArgumentException when it isn't an image, or the workspace has too many. */
    async addImageData(workspace: Workspace, user: User, binary: Uint8Array, extension: string, stem: string): Promise<ThemeImage> {
        if (!(DashboardTheme.IMAGE_TYPES as string[]).includes(extension) || binary.length > 5_120_000 || !looksLikeImage(binary)) {
            throw new InvalidArgumentException('That image can’t be used. Themes take PNG, JPEG, WebP, GIF or AVIF up to 5 MB.');
        }
        if (Storage.disk('public').files(DashboardTheme.imageFolder(workspace)).length >= DashboardTheme.MAX_IMAGES) {
            throw new InvalidArgumentException(`Themes can have up to ${DashboardTheme.MAX_IMAGES} images. Delete one in Settings › Theme first.`);
        }

        const name = `${Str.limit(stem, 40, '')}-${Str.random(6).toLowerCase()}.${extension}`;
        const p = `${DashboardTheme.imageFolder(workspace)}/${name}`;
        await Storage.disk('public').put(p, binary);
        await Activity.record(workspace, 'workspace.theme_image', name, null, user, { via: 'assistant' });

        return { name, url: DashboardTheme.imageUrl(p), size: binary.length };
    }

    async removeImage(workspace: Workspace, user: User, name: string): Promise<boolean> {
        const base = name.slice(name.lastIndexOf('/') + 1);
        const p = `${DashboardTheme.imageFolder(workspace)}/${base}`;
        if (!Storage.disk('public').exists(p)) return false;
        await Storage.disk('public').delete(p);
        await Activity.record(workspace, 'workspace.theme_image_remove', base, null, user);
        return true;
    }

    static imageFolder(workspace: Workspace): string {
        return `workspace-themes/${workspace.id}`;
    }

    /** A path on this panel, so it works on the workspace's own address and custom domains too. */
    static imageUrl(p: string): string {
        const url = Storage.disk('public').url(p);
        const host = parseUrlHost(url);
        return host === null || host === parseUrlHost(String(config('app.url') ?? '')) ? new URL(url).pathname : url;
    }

    private static normalise(css: string): string {
        return css.replaceAll('\r\n', '\n').replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '') + '\n';
    }

    private static nonEmpty(css: string | null): string | null {
        // PHP trim(): spaces, tabs, newlines, NUL and vertical tab only.
        return css === null || css.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '') === '' ? null : css;
    }
}

/** app(DashboardTheme::class). */
export function dashboardTheme(): DashboardTheme {
    return new DashboardTheme();
}
