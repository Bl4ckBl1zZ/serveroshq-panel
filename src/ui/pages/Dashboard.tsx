/**
 * resources/js/pages/Dashboard.vue: the starter kit's placeholder dashboard. No controller
 * renders it (the `dashboard` route redirects to a workspace); kept so the page lookup has it.
 */
import PlaceholderPattern from '@/ui/components/PlaceholderPattern';
import { trans } from '@/ui/lib/i18n';
import { Head } from '@/ui/lib/inertia';
import { dashboard } from '@/ui/routes';

export default function Dashboard() {
    return (
        <>
            <Head title={trans('Dashboard')} />

            <div className="flex h-full flex-1 flex-col gap-4 overflow-x-auto rounded-xl p-4">
                <div className="grid auto-rows-min gap-4 md:grid-cols-3">
                    <div className="relative aspect-video overflow-hidden rounded-xl border border-sidebar-border/70 dark:border-sidebar-border">
                        <PlaceholderPattern />
                    </div>
                    <div className="relative aspect-video overflow-hidden rounded-xl border border-sidebar-border/70 dark:border-sidebar-border">
                        <PlaceholderPattern />
                    </div>
                    <div className="relative aspect-video overflow-hidden rounded-xl border border-sidebar-border/70 dark:border-sidebar-border">
                        <PlaceholderPattern />
                    </div>
                </div>
                <div className="relative min-h-[100vh] flex-1 rounded-xl border border-sidebar-border/70 md:min-h-min dark:border-sidebar-border">
                    <PlaceholderPattern />
                </div>
            </div>
        </>
    );
}

Dashboard.layout = () => ({
    breadcrumbs: [
        {
            title: trans('Dashboard'),
            href: dashboard(),
        },
    ],
});
