'use client';

/** resources/js/pages/auth/SsoChooser.vue */
import { KeyRound } from 'lucide-react';
import { trans } from '@/ui/lib/i18n';
import { Head, Link } from '@/ui/lib/inertia';
import { login } from '@/ui/routes';

type Props = {
    workspace: string;
    connections: { name: string; url: string }[];
};

export default function SsoChooser({ connections }: Props) {
    return (
        <>
            <Head title={trans('Sign in with SSO')} />

            <div className="grid gap-2">
                {connections.map((connection) => (
                    <a key={connection.url} href={connection.url} className="au-btn au-btn-secondary">
                        <KeyRound className="size-4" strokeWidth={1.75} />
                        {connection.name}
                    </a>
                ))}
            </div>

            <p className="au-foot">
                <Link href={login.url()} className="au-link">
                    {trans('Sign in another way')}
                </Link>
            </p>
        </>
    );
}

SsoChooser.layout = ({ workspace }: Props) => ({
    title: trans('Sign in to :workspace', { workspace }),
    description: trans('Pick the account your company gave you.'),
    terms: true,
});
