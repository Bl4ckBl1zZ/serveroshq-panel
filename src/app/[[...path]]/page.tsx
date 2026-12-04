/**
 * Every Inertia page route (proxy.ts sends page navigations here): takes the
 * page the kernel resolved for this request and renders it with the React page
 * registered for its component (src/ui/pages/index.ts).
 */
import { server } from '@/serverRuntime';
import { requirePage } from '../_server/requirePage';
import { clientEnvFromProcess } from '@/ui/lib/clientEnv';
import { PageRenderer } from '../_components/PageRenderer';

export const dynamic = 'force-dynamic';

export default async function CatchAllPage() {
    const { page } = await requirePage();
    const { config, Dashboard, Edition } = await server();
    const routing = {
        edition: Edition.selfHosted() ? ('self-hosted' as const) : ('cloud' as const),
        appDomain: String(config('app.domain') ?? 'localhost'),
        dashboardHost: Dashboard.host(),
    };
    return <PageRenderer page={page} routing={routing} clientEnv={clientEnvFromProcess()} />;
}
