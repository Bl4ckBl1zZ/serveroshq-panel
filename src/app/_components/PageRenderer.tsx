'use client';

/**
 * Mounts the Inertia app (@inertiajs/react) on the page the kernel resolved
 * for this request. From here on, navigation is Inertia's: visits, form posts
 * and partial reloads talk to the kernel through /dispatch with X-Inertia, as
 * the Vue app did. The App Router only renders the first page of a load.
 */
import { App } from '@inertiajs/react';
import { use, useEffect } from 'react';
import type { InertiaPage } from '@/server/http/inertia';
import { boot } from '@/ui/app/boot';
import { initializeBlurIps } from '@/ui/lib/blurIps';
import { setClientEnv, type ClientEnv } from '@/ui/lib/clientEnv';
import { I18nProvider, LanguageScope } from '@/ui/lib/i18n';
import { setCurrentPage } from '@/ui/lib/inertia';
import { enterRequestScope } from '@/ui/lib/requestScope';
import { configureRoutes } from '@/ui/lib/route';
import { defaultLayout } from '@/ui/layouts/pickLayout';
import { loadPage } from '@/ui/pages/resolve';

export interface RouteSettings {
    edition: 'cloud' | 'self-hosted';
    appDomain: string;
    dashboardHost: string;
}

export function PageRenderer({ page, routing, clientEnv }: { page: InertiaPage; routing: RouteSettings; clientEnv?: ClientEnv }) {
    // Once, after hydration: the visits after it are Inertia's, which it listens to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => initializeBlurIps(page.props), []);

    const server = typeof window === 'undefined';
    const routes = { ...routing, origin: server ? originOf(page) : window.location.origin };
    // On the server these are per request; module variables would be shared by every request.
    if (!server || !enterRequestScope({ page, routes, env: clientEnv })) {
        setCurrentPage(page);
        if (clientEnv) setClientEnv(clientEnv);
        configureRoutes(routes);
    }
    const component = use(loadPage(page.component));
    const locale = typeof page.props.locale === 'string' ? page.props.locale : 'en';

    // Before <App> renders: router.init() fires the first `navigate`/`flash`
    // events, and app.ts registered its listeners before that.
    if (typeof window !== 'undefined') boot(page.props);

    return (
        <I18nProvider locale={locale}>
            <LanguageScope>
                <App
                    // Inertia types its page loosely; ours carries the same fields.
                    initialPage={page as never}
                    initialComponent={component}
                    resolveComponent={(name: string) => loadPage(name)}
                    defaultLayout={defaultLayout as never}
                />
            </LanguageScope>
        </I18nProvider>
    );
}

function originOf(page: InertiaPage): string {
    const appUrl = typeof page.props.appUrl === 'string' ? page.props.appUrl : '';
    try {
        return new URL(appUrl).origin;
    } catch {
        return '';
    }
}
