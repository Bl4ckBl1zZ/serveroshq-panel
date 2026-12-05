/** resources/js/pages/workspace/settings/Theme.vue */
import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import AppButton from '@/ui/components/workspace/AppButton';
import CssEditor from '@/ui/components/workspace/CssEditor';
import ThemeSplitPreview from '@/ui/components/workspace/ThemeSplitPreview';
import Tile from '@/ui/components/workspace/Tile';
import { useAssistant } from '@/ui/composables/useAssistant';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router, useForm } from '@/ui/lib/inertia';
import { SolarImagePlus, SolarLayers } from '@/ui/lib/solarIcons';
import { STANDARD_PREVIEW } from '@/ui/lib/themePreview';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { setThemePreview } from '@/ui/lib/workspaceTheme';
import themeRoutes from '@/ui/routes/workspace/settings/theme';
import draftRoutes from '@/ui/routes/workspace/settings/theme/draft';
import imageRoutes from '@/ui/routes/workspace/settings/theme/images';
import shareRoutes from '@/ui/routes/workspace/settings/theme/shares';
import type { Workspace } from '@/ui/types';

type Template = {
    key: string;
    name: string;
    description: string;
    credit: string;
    preview: { light: Record<string, string>; dark: Record<string, string> };
    css: string;
};

type Image = { name: string; url: string; size: number };

type Props = {
    workspace: Workspace;
    css: string;
    publishedCss: string | null;
    hasDraft: boolean;
    publishedAt: string | null;
    templates: Template[];
    images: Image[];
    maxImages: number;
    maxBytes: number;
    shares: {
        id: number;
        name: string;
        url: string;
        imports: number;
        createdAt: string | null;
    }[];
    sharedUrl: string | null;
};

function colours(template: Template, mode: 'light' | 'dark'): Record<string, string> {
    return { ...STANDARD_PREVIEW[mode], ...template.preview[mode] };
}

function fileSize(size: number): string {
    return size >= 1_000_000 ? `${(size / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1000))} KB`;
}

function shortDate(iso: string | null): string {
    return iso
        ? new Date(iso).toLocaleDateString(undefined, {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
          })
        : '';
}

async function copyText(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);

        return true;
    } catch {
        toast.error(trans("Couldn't copy it. Your browser didn't allow it."));

        return false;
    }
}

const th = 'px-3 py-2.5 text-left text-[12px]/4 font-medium';
const field =
    'h-8 min-w-0 grow basis-56 rounded-[9px] border border-(--ds-border-strong) bg-(--ds-field) px-3 text-[13px] text-(--ds-text) placeholder:text-(--ds-text-faint) focus-visible:outline-2 focus-visible:outline-(--ds-ring)';

export default function Theme({ workspace, css, publishedCss, hasDraft, templates, images, maxImages, maxBytes, shares, sharedUrl }: Props) {
    const form = useForm({ css });
    const upload = useForm<{ image: File | null }>({ image: null });
    const fileInput = useRef<HTMLInputElement>(null);
    const [confirmingOff, setConfirmingOff] = useState(false);
    const [copied, setCopied] = useState<string | null>(null);
    const assistant = useAssistant();

    // The latest props.css, for callbacks that run after a visit.
    const latestCss = useRef(css);
    useEffect(() => {
        latestCss.current = css;
    }, [css]);

    const bytes = new TextEncoder().encode(form.data.css).length;
    const live = publishedCss !== null;
    const canPublish = form.isDirty || hasDraft;
    const inUse = templates.find((t) => t.css.trim() === form.data.css.trim())?.key ?? null;
    const status = hasDraft ? trans('Draft, only you see it') : live ? trans('Published') : trans('Standard look');

    // What's typed shows on this page straight away, before it's saved.
    const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const isDirty = form.isDirty;
    useWatch(form.data.css, (next) => {
        clearTimeout(previewTimer.current);
        previewTimer.current = setTimeout(() => setThemePreview(isDirty ? next : null), 120);
    });

    // Ask AI edits the draft from the side chat: take it in unless something's being typed.
    useWatch(css, (next) => {
        if (form.isDirty) return;
        form.setDefaults({ css: next });
        form.setData({ css: next });
    });

    useEffect(
        () => () => {
            clearTimeout(previewTimer.current);
            setThemePreview(null);
        },
        [],
    );

    function settle(): void {
        // form.defaults({ css: form.css }); form.reset();
        form.setDefaults();
        setThemePreview(null);
    }

    function saveDraft(): void {
        form.put(onWorkspace(themeRoutes.draft(workspace.slug)).url, {
            preserveScroll: true,
            onSuccess: settle,
        });
    }

    function publish(): void {
        form.post(onWorkspace(themeRoutes.publish(workspace.slug)).url, {
            preserveScroll: true,
            onSuccess: settle,
        });
    }

    function applyTemplate(template: Template): void {
        form.setData('css', template.css);
        saveDraft();
    }

    function discard(): void {
        if (!hasDraft) {
            form.reset();
            setThemePreview(null);
            return;
        }
        router.delete(onWorkspace(draftRoutes.destroy(workspace.slug)).url, {
            preserveScroll: true,
            onSuccess: () => {
                form.setDefaults({ css: latestCss.current });
                form.setData({ css: latestCss.current });
                setThemePreview(null);
            },
        });
    }

    function turnOff(): void {
        if (!confirmingOff) {
            setConfirmingOff(true);
            return;
        }
        router.delete(onWorkspace(themeRoutes.destroy(workspace.slug)).url, {
            preserveScroll: true,
            onFinish: () => setConfirmingOff(false),
        });
    }

    function askAi(): void {
        assistant.setComposer(trans('Change the dashboard theme: '));
        assistant.setOpen(true);
    }

    function pickImage(event: ChangeEvent<HTMLInputElement>): void {
        const input = event.target;
        const file = input.files?.[0] ?? null;
        upload.setData('image', file);
        input.value = '';
        if (!file) return;
        upload.post(onWorkspace(imageRoutes.store(workspace.slug)).url, {
            preserveScroll: true,
            forceFormData: true,
            onSuccess: () => upload.reset(),
        });
    }

    function removeImage(image: Image): void {
        const route = imageRoutes.destroy({ workspace: workspace.slug, image: image.name });
        router.delete(onWorkspace(route).url, { preserveScroll: true });
    }

    async function copy(image: Image): Promise<void> {
        if (!(await copyText(`url(${image.url})`))) return;
        setCopied(image.name);
        setTimeout(() => setCopied((current) => (current === image.name ? null : current)), 1600);
    }

    function setAsBackground(image: Image): void {
        const rule = `\n[data-theme-part='content'] {\n    background: var(--ds-frame) url(${image.url}) center / cover no-repeat;\n}\n`;
        form.setData('css', form.data.css.trimEnd() + '\n' + rule);
    }

    // Sharing: a link others can add to their own workspace, or the CSS as a file.
    const shareForm = useForm({
        name: trans(':workspace theme', { workspace: workspace.name }),
        css: '',
    });
    const importForm = useForm<{ link: string; file: File | null }>({ link: '', file: null });
    const importPicker = useRef<HTMLInputElement>(null);
    const shareError = (shareForm.errors as Record<string, string | undefined>).share ?? shareForm.errors.css;
    const [copiedLink, setCopiedLink] = useState<string | null>(null);

    function createShare(e: FormEvent): void {
        e.preventDefault();
        shareForm.setData('css', form.data.css);
        shareForm.post(onWorkspace(shareRoutes.store(workspace.slug)).url, { preserveScroll: true });
    }

    function stopSharing(id: number): void {
        const route = shareRoutes.destroy({ workspace: workspace.slug, share: id });
        router.delete(onWorkspace(route).url, { preserveScroll: true });
    }

    async function copyLink(url: string): Promise<void> {
        if (!(await copyText(url))) return;
        setCopiedLink(url);
        setTimeout(() => setCopiedLink((current) => (current === url ? null : current)), 1600);
    }

    function downloadCss(): void {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([form.data.css], { type: 'text/css' }));
        link.download = `${workspace.slug}-theme.css`;
        link.click();
        // Some browsers start the download after click() returns.
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    // An import replaces the draft, so the editor takes it even over unsaved edits.
    function imported(page: { props: Record<string, unknown> }): void {
        importForm.reset();
        const next = typeof page.props.css === 'string' ? page.props.css : latestCss.current;
        form.setDefaults({ css: next });
        form.setData({ css: next });
        setThemePreview(null);
    }

    function importLink(e: FormEvent): void {
        e.preventDefault();
        importForm.setData('file', null);
        importForm.post(onWorkspace(themeRoutes.import(workspace.slug)).url, {
            preserveScroll: true,
            onSuccess: imported,
        });
    }

    function importFile(event: ChangeEvent<HTMLInputElement>): void {
        const picker = event.target;
        const file = picker.files?.[0] ?? null;
        importForm.setData('file', file);
        picker.value = '';
        if (!file) return;
        importForm.setData('link', '');
        importForm.post(onWorkspace(themeRoutes.import(workspace.slug)).url, {
            preserveScroll: true,
            forceFormData: true,
            onSuccess: imported,
        });
    }

    return (
        <>
            <Head title={trans('Theme')} />

            <div className="flex flex-col">
                <Tile
                    id="theme-css"
                    title={trans('Theme')}
                    description={trans(
                        'Your own CSS on top of the dashboard, for everyone in this workspace. Anything can be changed. Edits stay a draft only you see until you publish them.',
                    )}
                    icon={SolarLayers}
                    actions={
                        <>
                            <span className="flex items-center gap-1.5 text-xs/4 text-(--ds-text-muted)">
                                <span aria-hidden="true" className={cn('size-1.5 rounded-full', hasDraft ? 'bg-(--ds-amber)' : live ? 'bg-(--ds-green)' : 'bg-(--ds-text-faint)')} />
                                {status}
                            </span>
                            <AppButton size="sm" onClick={askAi}>
                                {trans('Ask AI')}
                            </AppButton>
                        </>
                    }
                    footer={
                        <>
                            <span className={cn('mr-auto text-xs/4 text-(--ds-text-muted) tabular-nums', bytes > maxBytes && 'text-(--ds-red)')}>
                                {trans(':used of :max KB', {
                                    used: (bytes / 1000).toFixed(1),
                                    max: String(Math.round(maxBytes / 1000)),
                                })}
                            </span>
                            {hasDraft || form.isDirty ? (
                                <AppButton variant="quiet" disabled={form.processing} onClick={discard}>
                                    {hasDraft ? trans('Discard draft') : trans('Undo changes')}
                                </AppButton>
                            ) : null}
                            <AppButton disabled={form.processing || !form.isDirty} onClick={saveDraft}>
                                {trans('Save draft')}
                            </AppButton>
                            <AppButton variant="primary" disabled={form.processing || !canPublish} onClick={publish}>
                                {trans('Publish')}
                            </AppButton>
                        </>
                    }
                >
                    <div className="flex flex-col gap-2">
                        <label htmlFor="theme-css-input" className="sr-only">
                            {trans('CSS')}
                        </label>
                        <CssEditor
                            id="theme-css-input"
                            value={form.data.css}
                            onValueChange={(v) => form.setData('css', v)}
                            invalid={!!form.errors.css}
                            placeholder={trans('/* Pick a template below, ask AI, or write CSS here. */')}
                        />
                        <InputError message={form.errors.css} />
                        <p className="text-xs/4 text-(--ds-text-muted)">
                            {trans('Broke something? Add ?theme=off to any dashboard address to turn custom CSS off for you, and ?theme=on to bring it back.')}
                        </p>
                    </div>
                </Tile>

                <Tile id="templates" icon="table-fill" title={trans('Templates')} description={trans('Pick one to start from. It becomes your draft, so you can change it before anyone sees it.')}>
                    <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4" role="group" aria-label={trans('Templates')}>
                        {templates.map((template) => (
                            <button
                                key={template.key}
                                type="button"
                                className="group flex cursor-pointer flex-col gap-2 rounded-[12px] p-1.5 text-left transition-[background-color,box-shadow] duration-150 hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-wait aria-pressed:shadow-[0_0_0_2px_var(--ds-accent)] motion-reduce:transition-none"
                                aria-pressed={inUse === template.key}
                                title={template.description + (template.credit !== 'ServerOS' ? ` (${template.credit})` : '')}
                                disabled={form.processing}
                                onClick={() => applyTemplate(template)}
                            >
                                <ThemeSplitPreview className="rounded-[8px] shadow-[0_0_0_1px_var(--ds-border)]" light={colours(template, 'light')} dark={colours(template, 'dark')} />
                                <span className="flex items-center justify-between gap-2 px-1 pb-0.5">
                                    <span className="truncate text-[13px]/5 font-medium">{template.name}</span>
                                    {inUse === template.key ? (
                                        <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-(--ds-accent) text-(--ds-primary-text)">
                                            <Check className="size-2.5" strokeWidth={3} />
                                            <span className="sr-only">{trans('In use')}</span>
                                        </span>
                                    ) : null}
                                </span>
                            </button>
                        ))}
                    </div>
                </Tile>

                <Tile
                    id="images"
                    icon="upload-fill"
                    title={trans('Images')}
                    description={trans('Pictures for backgrounds and anything else a theme shows. Up to :count, 5 MB each.', { count: String(maxImages) })}
                    padded={false}
                    actions={
                        <>
                            <input
                                ref={fileInput}
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                                className="sr-only"
                                tabIndex={-1}
                                onChange={pickImage}
                            />
                            <AppButton size="sm" disabled={upload.processing || images.length >= maxImages} onClick={() => fileInput.current?.click()}>
                                <SolarImagePlus className="size-3.5" strokeWidth={1.75} />
                                {upload.processing ? trans('Uploading…') : trans('Upload')}
                            </AppButton>
                        </>
                    }
                >
                    {upload.errors.image ? <InputError className="px-4 pt-3" message={upload.errors.image} /> : null}
                    {images.length ? (
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[560px] text-[13px]/5">
                                <thead>
                                    <tr className="text-(--ds-text-muted)">
                                        <th className={cn(th, 'w-20 pl-4')}>
                                            <span className="sr-only">{trans('Preview')}</span>
                                        </th>
                                        <th className={th}>{trans('Name')}</th>
                                        <th className={th}>{trans('Size')}</th>
                                        <th className={cn(th, 'pr-4')} />
                                    </tr>
                                </thead>
                                <tbody>
                                    {images.map((image) => (
                                        <tr key={image.name} className="border-t border-(--ds-divider)">
                                            <td className="py-2 pr-3 pl-4">
                                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                                <img src={image.url} alt="" loading="lazy" className="h-9 w-14 rounded-[5px] object-cover shadow-[0_0_0_1px_var(--ds-border)]" />
                                            </td>
                                            <td className="px-3 py-2 font-ui-mono text-[12px] break-all text-(--ds-text-secondary)">{image.name}</td>
                                            <td className="px-3 py-2 whitespace-nowrap text-(--ds-text-muted) tabular-nums">{fileSize(image.size)}</td>
                                            <td className="py-2 pr-4 pl-3">
                                                <div className="flex items-center justify-end gap-1.5">
                                                    <AppButton size="xs" onClick={() => setAsBackground(image)}>
                                                        {trans('Use as background')}
                                                    </AppButton>
                                                    <AppButton size="xs" variant="quiet" onClick={() => void copy(image)}>
                                                        {copied === image.name ? trans('Copied') : trans('Copy url()')}
                                                    </AppButton>
                                                    <AppButton size="xs" variant="danger" onClick={() => removeImage(image)}>
                                                        {trans('Delete')}
                                                    </AppButton>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <p className="px-4 py-6 text-center text-[13px]/5 text-(--ds-text-muted)">{trans('No images yet.')}</p>
                    )}
                </Tile>

                <Tile
                    id="share"
                    icon="open-fill"
                    title={trans('Share and import')}
                    description={trans('Share your theme with a link anyone can add to their own workspace, or bring one in from a link or a .css file.')}
                    padded={false}
                >
                    <div className="flex flex-col divide-y divide-(--ds-divider)">
                        <div className="flex flex-col gap-2 px-4 py-3.5">
                            <span className="text-[13px]/5 font-medium">{trans('Share a link')}</span>
                            <form className="flex flex-wrap gap-2" onSubmit={createShare}>
                                <label htmlFor="share-name" className="sr-only">
                                    {trans('Theme name')}
                                </label>
                                <input
                                    id="share-name"
                                    value={shareForm.data.name}
                                    onChange={(e) => shareForm.setData('name', e.target.value)}
                                    maxLength={80}
                                    placeholder={trans('Theme name')}
                                    className={field}
                                />
                                <AppButton type="submit" disabled={shareForm.processing || !form.data.css.trim() || !shareForm.data.name.trim()}>
                                    {trans('Create link')}
                                </AppButton>
                                <AppButton disabled={!form.data.css.trim()} onClick={downloadCss}>
                                    {trans('Download .css')}
                                </AppButton>
                            </form>
                            <InputError message={shareError} />
                            {sharedUrl ? (
                                <div className="flex flex-wrap items-center gap-2 rounded-[9px] bg-(--ds-green-bg) px-3 py-2 text-[13px]/5" role="status">
                                    <span className="text-(--ds-text-secondary)">{trans('Link ready:')}</span>
                                    <a href={sharedUrl} target="_blank" rel="noopener" className="min-w-0 truncate font-ui-mono text-[12px] text-(--ds-text) underline-offset-2 hover:underline">
                                        {sharedUrl}
                                    </a>
                                    <AppButton size="xs" className="ml-auto" onClick={() => void copyLink(sharedUrl)}>
                                        {copiedLink === sharedUrl ? trans('Copied') : trans('Copy')}
                                    </AppButton>
                                </div>
                            ) : null}
                            <p className="text-xs/4 text-(--ds-text-muted)">{trans('The link shares what’s in the editor now, with the images it uses. Later changes don’t change it.')}</p>
                        </div>

                        <div className="flex flex-col gap-2 px-4 py-3.5">
                            <span className="text-[13px]/5 font-medium">{trans('Import')}</span>
                            <form className="flex flex-wrap gap-2" onSubmit={importLink}>
                                <label htmlFor="import-link" className="sr-only">
                                    {trans('Theme link')}
                                </label>
                                <input
                                    id="import-link"
                                    value={importForm.data.link}
                                    onChange={(e) => importForm.setData('link', e.target.value)}
                                    maxLength={300}
                                    placeholder={trans('Paste a theme link')}
                                    className={field}
                                />
                                <AppButton type="submit" disabled={importForm.processing || !importForm.data.link.trim()}>
                                    {trans('Import')}
                                </AppButton>
                                <input ref={importPicker} type="file" accept=".css,text/css" className="sr-only" tabIndex={-1} onChange={importFile} />
                                <AppButton disabled={importForm.processing} onClick={() => importPicker.current?.click()}>
                                    {trans('Upload .css')}
                                </AppButton>
                            </form>
                            <InputError message={importForm.errors.link || importForm.errors.file} />
                            <p className="text-xs/4 text-(--ds-text-muted)">{trans('It replaces what’s in the editor as your draft, so you can look before anyone else sees it.')}</p>
                        </div>

                        {shares.length ? (
                            <div className="overflow-x-auto">
                                <table className="w-full min-w-[560px] text-[13px]/5">
                                    <thead>
                                        <tr className="text-(--ds-text-muted)">
                                            <th className={cn(th, 'pl-4')}>{trans('Shared links')}</th>
                                            <th className={th}>{trans('Created')}</th>
                                            <th className={th}>{trans('Added')}</th>
                                            <th className={cn(th, 'pr-4')} />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {shares.map((share) => (
                                            <tr key={share.id} className="border-t border-(--ds-divider)">
                                                <td className="py-2 pr-3 pl-4">
                                                    <a href={share.url} target="_blank" rel="noopener" className="font-medium underline-offset-2 hover:underline">
                                                        {share.name}
                                                    </a>
                                                </td>
                                                <td className="px-3 py-2 whitespace-nowrap text-(--ds-text-muted)" suppressHydrationWarning>
                                                    {shortDate(share.createdAt)}
                                                </td>
                                                <td className="px-3 py-2 text-(--ds-text-muted) tabular-nums">{share.imports}</td>
                                                <td className="py-2 pr-4 pl-3">
                                                    <div className="flex items-center justify-end gap-1.5">
                                                        <AppButton size="xs" onClick={() => void copyLink(share.url)}>
                                                            {copiedLink === share.url ? trans('Copied') : trans('Copy link')}
                                                        </AppButton>
                                                        <AppButton size="xs" variant="danger" onClick={() => stopSharing(share.id)}>
                                                            {trans('Stop sharing')}
                                                        </AppButton>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : null}
                    </div>
                </Tile>

                {live ? (
                    <Tile
                        id="standard-look"
                        icon="settings-fill"
                        title={trans('Standard look')}
                        description={trans('Take the published theme off for everyone and go back to how ServerOS looks out of the box.')}
                    >
                        <div>
                            <AppButton variant="danger" onClick={turnOff}>
                                {confirmingOff ? trans('Click again to take it off') : trans('Go back to the standard look')}
                            </AppButton>
                        </div>
                    </Tile>
                ) : null}
            </div>
        </>
    );
}
