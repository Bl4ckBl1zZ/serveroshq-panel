/** resources/js/pages/settings/Appearance.vue */
import AppearanceTabs from '@/ui/components/AppearanceTabs';
import Heading from '@/ui/components/Heading';
import NavLayoutTabs from '@/ui/components/NavLayoutTabs';
import { trans } from '@/ui/lib/i18n';
import { Head } from '@/ui/lib/inertia';
import { edit } from '@/ui/routes/appearance';

export default function Appearance() {
    return (
        <>
            <Head title={trans('Appearance settings')} />

            <h1 className="sr-only">{trans('Appearance settings')}</h1>

            <div className="space-y-6">
                <Heading variant="small" title={trans('Appearance settings')} description={trans('Update the appearance settings for your account')} />
                <AppearanceTabs />
            </div>

            <div className="space-y-6">
                <Heading
                    variant="small"
                    title={trans('Navigation')}
                    description={trans('Where the dashboard’s sections go: tabs along the top, or a sidebar down the left. Phones always use the menu.')}
                />
                <NavLayoutTabs />
            </div>
        </>
    );
}

Appearance.layout = () => ({
    breadcrumbs: [
        {
            title: trans('Appearance settings'),
            href: edit(),
        },
    ],
});
