'use client';

/** resources/js/pages/auth/JoinRequested.vue */
import { trans } from '@/ui/lib/i18n';
import { Head, Link } from '@/ui/lib/inertia';
import { dashboard } from '@/ui/routes';

type Props = { workspaces: string[] };

function titleFor(workspaces: string[]): string {
    return workspaces.length ? trans('Asked to join :workspace', { workspace: workspaces.join(', ') }) : trans('Nothing waiting');
}

export default function JoinRequested({ workspaces }: Props) {
    return (
        <>
            <Head title={titleFor(workspaces)} />

            <Link href={dashboard.url()} className="au-btn au-btn-secondary">
                {trans('Go to your dashboard')}
            </Link>
        </>
    );
}

JoinRequested.layout = ({ workspaces }: Props) => ({
    title: titleFor(workspaces),
    description: workspaces.length
        ? trans('An admin will let you in. Once they do, it shows up in your workspaces.')
        : trans('You’re not waiting to join any workspace.'),
});
