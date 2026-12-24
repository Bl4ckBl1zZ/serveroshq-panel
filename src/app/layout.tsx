/**
 * Root layout: resources/views/app.blade.php's shell (lang, dark class from the
 * appearance cookie or a workspace theme made for one mode, the system-theme and
 * GPU checks, favicons, the CSRF meta tag, fonts and app.css).
 */
import { createElement, type ReactNode } from 'react';
import type { Viewport } from 'next';
import { cookies } from 'next/headers';
import { validAppearance } from '@/appearance';
import { server } from '@/serverRuntime';
import { currentPage } from './_server/requirePage';
import { packageRootView } from '@/ui/extensions';
import { startsOnNewDesign } from '@/ui/lib/newDesign';
import { hasMobileLayout, mobileLayoutViewport } from '@/ui/lib/mobileLayoutHead';
import { savedAppearance } from '@/ui/lib/savedAppearance';
import { BRIDGE_ID, STYLE_ID } from '@/ui/lib/themeBridge';
import { workspaceThemeHead } from '@/ui/lib/workspaceThemeHead';
import { HeadTags } from './_components/HeadTags';
import '@/ui/styles/app.css';

export const dynamic = 'force-dynamic';

const SYSTEM_THEME = `(function(){var a=document.documentElement.dataset.appearance||'system';if(a==='system'&&!document.documentElement.dataset.themeAppearance){if(window.matchMedia('(prefers-color-scheme: dark)').matches){document.documentElement.classList.add('dark');}}})();`;

const GPU_CHECK = `(function(){var slow;try{slow=sessionStorage.getItem('so-no-gpu');}catch(e){}if(slow===null||slow===undefined){slow='0';try{var gl=document.createElement('canvas').getContext('webgl',{failIfMajorPerformanceCaveat:true});if(!gl){slow='1';}else{var info=gl.getExtension('WEBGL_debug_renderer_info');var renderer=info?String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)):'';if(/swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer)){slow='1';}var lose=gl.getExtension('WEBGL_lose_context');if(lose)lose.loseContext();}}catch(e){}try{sessionStorage.setItem('so-no-gpu',slow);}catch(e){}}if(slow==='1'){document.documentElement.classList.add('no-gpu');}})();`;

/**
 * The viewport tag, which Next writes itself (one in the head below would be a second), and the
 * phone layout's theme colour.
 */
export async function generateViewport(): Promise<Viewport> {
    const { bootHttp } = await server();
    await bootHttp();
    const parked = await currentPage();
    return mobileLayoutViewport(parked?.page, validAppearance((await cookies()).get('appearance')?.value));
}

export default async function RootLayout({ children }: { children: ReactNode }) {
    const { bootHttp, config, extensions } = await server();
    await bootHttp();
    const parked = await currentPage();
    const page = parked?.page;
    // A package site's root view (Inertia::setRootView) draws the whole document itself.
    const SiteRoot = parked ? packageRootView(parked.rootView) : null;
    // (A registered component looked up by name, not one made here: createElement says so.)
    if (SiteRoot && page) return createElement(SiteRoot, { page, csrfToken: parked?.csrfToken ?? null }, children);
    const jar = await cookies();
    const appearance = savedAppearance(page?.props ?? {}) ?? validAppearance(jar.get('appearance')?.value) ?? 'system';
    const { appearance: themeAppearance, bridge: themeBridge, style: themeStyle } = workspaceThemeHead(page?.props.workspaceTheme);
    const dark = themeAppearance !== null ? themeAppearance === 'dark' : appearance === 'dark';
    const locale = String(page?.props.locale ?? config('app.locale') ?? 'en').replace('_', '-');
    // Covers the page until PageRenderer's initializeBlurIps has found the addresses on it.
    const blurIps = (page?.props.auth as { user?: { blur_ips?: boolean } | null } | undefined)?.user?.blur_ips === true;
    // The new dashboard's colours are there from the first paint; the page's layout keeps the class after that.
    const dashNew = startsOnNewDesign(page?.component ?? '', page?.props.auth);
    const mobileLayout = hasMobileLayout(page);
    const local = config('app.env') === 'local';
    const component = page?.component ?? '';
    const authTitle = ({ 'auth/Login': 'Sign in', 'auth/Register': 'Create account', 'auth/ForgotPassword': 'Forgot password', 'auth/ResetPassword': 'Reset password' } as Record<string, string>)[component];

    return (
        <html
            lang={locale}
            className={[dark && 'dark', dashNew && 'dash-new', mobileLayout && 'mobile-ui'].filter(Boolean).join(' ') || undefined}
            data-appearance={appearance}
            {...(themeAppearance ? { 'data-theme-appearance': themeAppearance } : {})}
            {...(blurIps ? { 'data-blur-ips': 'waiting' } : {})}
            suppressHydrationWarning
        >
            <head>
                <meta charSet="utf-8" />
                {mobileLayout ? (
                    // Added to the Home Screen, it opens full screen like an app, under the system status bar.
                    <>
                        <meta name="mobile-web-app-capable" content="yes" />
                        <meta name="apple-mobile-web-app-capable" content="yes" />
                        <meta name="apple-mobile-web-app-title" content={String(config('app.name'))} />
                    </>
                ) : null}
                {parked?.csrfToken ? <meta name="csrf-token" content={parked.csrfToken} /> : null}
                <script dangerouslySetInnerHTML={{ __html: SYSTEM_THEME }} />
                <script dangerouslySetInnerHTML={{ __html: GPU_CHECK }} />
                <style dangerouslySetInnerHTML={{ __html: 'html{background-color:oklch(1 0 0);}html.dark{background-color:#181818;}' }} />
                {local ? (
                    <>
                        <link rel="icon" href="/favicon-local.png" sizes="64x64" type="image/png" />
                        <link rel="icon" href="/favicon-local.svg" type="image/svg+xml" />
                        <link rel="apple-touch-icon" href="/apple-touch-icon-local.png" />
                    </>
                ) : (
                    <>
                        <link rel="icon" href="/favicon.ico?v=6" sizes="32x32" />
                        <link rel="icon" href="/favicon.png?v=6" sizes="64x64" type="image/png" />
                        <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=6" />
                    </>
                )}
                {component === 'status/Show' ? null : <meta name="robots" content="noindex" />}
                {authTitle ? (
                    <meta
                        name="description"
                        content={
                            component === 'auth/Register'
                                ? 'Create a ServerOS account: connect the servers you already own and manage everything on them from one panel.'
                                : 'Sign in to ServerOS, the panel for the servers you already own.'
                        }
                    />
                ) : null}
                {page ? <HeadTags tags={extensions().headTags(page as unknown as Record<string, unknown>)} /> : null}
                {themeBridge !== null ? <style id={BRIDGE_ID} dangerouslySetInnerHTML={{ __html: themeBridge }} /> : null}
                {themeStyle !== null ? <style id={STYLE_ID} dangerouslySetInnerHTML={{ __html: themeStyle }} /> : null}
            </head>
            <body className="font-sans antialiased">{children}</body>
        </html>
    );
}
