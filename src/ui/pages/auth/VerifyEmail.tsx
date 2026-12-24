'use client';

/** resources/js/pages/auth/VerifyEmail.vue */
import { LoaderCircle } from 'lucide-react';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link } from '@/ui/lib/inertia';
import { logout } from '@/ui/routes';
import { send } from '@/ui/routes/verification';

export default function VerifyEmail({ status }: { status?: string }) {
    return (
        <>
            <Head title={trans('Check your email')} />

            {status === 'verification-link-sent' ? (
                <p role="status" className="au-notice mt-0! mb-6">
                    {trans('We sent a new link. Check your inbox.')}
                </p>
            ) : null}

            <Form {...send.form()}>
                {({ processing }) => (
                    <button type="submit" className="au-btn au-btn-secondary" disabled={processing}>
                        {processing ? <LoaderCircle className="size-4 animate-spin" /> : null}
                        {trans('Resend the link')}
                    </button>
                )}
            </Form>

            <p className="au-foot">
                {trans('Not you?') + ' '}
                <Link href={logout.url()} method="post" as="button" className="au-link">
                    {trans('Sign out')}
                </Link>
            </p>
        </>
    );
}

VerifyEmail.layout = () => ({
    title: trans('Check your email'),
    description: trans('We sent you a link to confirm your email address. Open it to carry on.'),
});
