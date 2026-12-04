'use client';

/** resources/js/pages/auth/JoinRequested.vue */
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Head, Link } from '@/ui/lib/inertia';
import { dashboard } from '@/ui/routes';

export default function JoinRequested({ workspaces }: { workspaces: string[] }) {
    const title = workspaces.length
        ? trans('Asked to join :workspace', {
              workspace: workspaces.join(', '),
          })
        : trans('Nothing waiting');

    return (
        <>
            <Head title={title} />

            <div className="flex flex-col gap-5 text-center">
                <div className="flex flex-col gap-1.5">
                    <h2 className="text-[15px]/5 font-medium text-(--ds-text)">{title}</h2>
                    <p className="text-[13px]/5 text-(--ds-text-muted)">
                        {workspaces.length
                            ? trans('An admin will let you in. Once they do, it shows up in your workspaces.')
                            : trans('You’re not waiting to join any workspace.')}
                    </p>
                </div>

                <Link href={dashboard.url()} className={appButtonClasses('secondary', 'md', 'w-full')}>
                    {trans('Go to your dashboard')}
                </Link>
            </div>
        </>
    );
}

JoinRequested.layout = () => ({ title: '' });
