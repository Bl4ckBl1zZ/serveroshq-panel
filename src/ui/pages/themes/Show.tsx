/** resources/js/pages/themes/Show.vue */
/* eslint-disable @next/next/no-html-link-for-pages -- plain links (a full page load), as in the Vue page */
import { useEffect, useRef, useState } from 'react';
import InputError from '@/ui/components/InputError';
import AppButton from '@/ui/components/workspace/AppButton';
import CssEditor from '@/ui/components/workspace/CssEditor';
import ThemeSplitPreview from '@/ui/components/workspace/ThemeSplitPreview';
import { trans } from '@/ui/lib/i18n';
import { Head, useForm, usePage } from '@/ui/lib/inertia';
import { STANDARD_PREVIEW } from '@/ui/lib/themePreview';

type Props = {
    theme: {
        name: string;
        css: string;
        url: string;
        imports: number;
        preview: {
            light: Record<string, string>;
            dark: Record<string, string>;
        };
    };
    signedIn: boolean;
    workspaces: { slug: string; name: string }[];
};

export default function Show({ theme, signedIn, workspaces }: Props) {
    const page = usePage();
    const appName = String(page.props.name ?? 'ServerOS');
    const form = useForm({ workspace: workspaces[0]?.slug ?? '' });
    const [css, setCss] = useState(theme.css);
    const [copied, setCopied] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(timer.current), []);
    const token = theme.url.split('/').pop() ?? '';

    const light = { ...STANDARD_PREVIEW.light, ...theme.preview.light };
    const dark = { ...STANDARD_PREVIEW.dark, ...theme.preview.dark };
    const added = theme.imports === 1 ? trans('Added to 1 workspace') : trans('Added to :count workspaces', { count: String(theme.imports) });

    function add(): void {
        form.post(`/themes/${token}/import`);
    }

    async function copyLink(): Promise<void> {
        await navigator.clipboard.writeText(theme.url);
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1600);
    }

    function download(): void {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([theme.css], { type: 'text/css' }));
        link.download = `${theme.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'theme'}.css`;
        link.click();
        // Some browsers start the download after click() returns.
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    return (
        <>
            <Head title={theme.name} />

            <div className="ds-root workspace-panel min-h-dvh bg-(--ds-panel) font-ui text-(--ds-text) antialiased">
                <header className="mx-auto flex max-w-4xl items-center justify-between px-5 py-5 sm:px-8">
                    <a href="/" className="flex items-center gap-2 rounded-[6px] text-[14px] font-semibold focus-visible:outline-2 focus-visible:outline-(--ds-ring)">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/images/landing/serveros-logo.svg" alt="" className="size-[18px] object-contain invert dark:invert-0" />
                        {appName}
                    </a>
                </header>

                <main className="mx-auto flex max-w-4xl flex-col gap-6 px-5 pb-16 sm:px-8">
                    <div className="flex flex-wrap items-end justify-between gap-4">
                        <div className="flex flex-col gap-1">
                            <p className="text-[13px]/5 text-(--ds-text-muted)">{trans('A dashboard theme for :app', { app: appName })}</p>
                            <h1 className="text-[24px]/8 font-semibold tracking-[-0.01em] text-balance">{theme.name}</h1>
                            {theme.imports > 0 ? <p className="text-[13px]/5 text-(--ds-text-muted)">{added}</p> : null}
                        </div>
                        <div className="flex gap-2">
                            <AppButton onClick={() => void copyLink()}>{copied ? trans('Copied') : trans('Copy link')}</AppButton>
                            <AppButton onClick={download}>{trans('Download .css')}</AppButton>
                        </div>
                    </div>

                    <ThemeSplitPreview className="rounded-[14px] shadow-[0_0_0_1px_var(--ds-border)]" light={light} dark={dark} />

                    <section className="ds-tile flex flex-col gap-3 p-5" aria-labelledby="add-theme">
                        <div className="flex flex-col gap-0.5">
                            <h2 id="add-theme" className="text-[14px]/5 font-medium">
                                {trans('Add it to your workspace')}
                            </h2>
                            <p className="text-[13px]/5 text-(--ds-text-muted)">
                                {trans('It becomes your draft, so only you see it until you publish it. Images it uses come with it.')}
                            </p>
                        </div>

                        {signedIn && workspaces.length ? (
                            <form
                                className="flex flex-wrap items-center gap-2"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    add();
                                }}
                            >
                                <label htmlFor="theme-workspace" className="sr-only">
                                    {trans('Workspace')}
                                </label>
                                <select
                                    id="theme-workspace"
                                    value={form.data.workspace}
                                    onChange={(e) => form.setData('workspace', e.target.value)}
                                    className="ds-select h-8 min-w-48 rounded-[9px] border border-(--ds-border-strong) bg-(--ds-field) pl-3 text-[13px] text-(--ds-text)"
                                >
                                    {workspaces.map((workspace) => (
                                        <option key={workspace.slug} value={workspace.slug}>
                                            {workspace.name}
                                        </option>
                                    ))}
                                </select>
                                <AppButton type="submit" variant="primary" disabled={form.processing}>
                                    {trans('Add theme')}
                                </AppButton>
                                <InputError className="basis-full" message={form.errors.workspace} />
                            </form>
                        ) : signedIn ? (
                            <p className="text-[13px]/5 text-(--ds-text-secondary)">{trans('You need to be an owner or admin of a workspace to change its theme.')}</p>
                        ) : (
                            <div className="flex flex-wrap items-center gap-2">
                                <a
                                    href={`/themes/${token}/add`}
                                    className="inline-flex h-8 items-center rounded-[9px] border border-(--ds-primary-border) bg-(--ds-primary-bg) px-3 text-[13px] font-medium text-(--ds-primary-text) hover:bg-(--ds-primary-bg-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                                >
                                    {trans('Sign in to add it')}
                                </a>
                                <a href="/register" className="text-[13px] text-(--ds-text-secondary) underline-offset-2 hover:underline">
                                    {trans('New here? Create an account')}
                                </a>
                            </div>
                        )}
                    </section>

                    <section className="flex flex-col gap-2" aria-labelledby="theme-css">
                        <h2 id="theme-css" className="text-[14px]/5 font-medium">
                            CSS
                        </h2>
                        <CssEditor value={css} onValueChange={setCss} readonly />
                    </section>
                </main>
            </div>
        </>
    );
}
