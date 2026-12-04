/** resources/js/pages/settings/Profile.vue */
import { useState } from 'react';
import DeleteUser from '@/ui/components/DeleteUser';
import Heading from '@/ui/components/Heading';
import InputError from '@/ui/components/InputError';
import PasswordInput from '@/ui/components/PasswordInput';
import { Button } from '@/ui/components/ui/button';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link, usePage } from '@/ui/lib/inertia';
import { edit, update } from '@/ui/routes/profile';
import { send } from '@/ui/routes/verification';
import type { SharedProps } from '@/ui/types';

type Props = {
    hasPassword?: boolean;
};

export default function Profile({ hasPassword }: Props) {
    const page = usePage<SharedProps>();
    const user = page.props.auth.user;
    const [email, setEmail] = useState(user.email);
    const changingEmail = hasPassword && email.trim().toLowerCase() !== user.email.toLowerCase();

    return (
        <>
            <Head title={trans('Profile settings')} />

            <h1 className="sr-only">{trans('Profile settings')}</h1>

            <div className="flex flex-col space-y-6">
                <Heading variant="small" title={trans('Profile')} description={trans('Update your name and email address')} />

                <Form {...update.form()} className="space-y-6">
                    {({ errors, processing }) => (
                        <>
                            <div className="grid gap-2">
                                <Label htmlFor="name">{trans('Name')}</Label>
                                <Input id="name" className="mt-1 block w-full" name="name" defaultValue={user.name} required autoComplete="name" placeholder={trans('Full name')} />
                                <InputError className="mt-2" message={errors.name} />
                            </div>

                            <div className="grid gap-2">
                                <Label htmlFor="email">{trans('Email address')}</Label>
                                <Input
                                    id="email"
                                    type="email"
                                    className="mt-1 block w-full"
                                    name="email"
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    required
                                    autoComplete="username"
                                    placeholder={trans('Email address')}
                                />
                                <InputError className="mt-2" message={errors.email} />
                            </div>

                            {changingEmail ? (
                                <div className="grid gap-2">
                                    <Label htmlFor="current_password">{trans('Your password')}</Label>
                                    <PasswordInput
                                        id="current_password"
                                        name="current_password"
                                        className="mt-1 block w-full"
                                        required
                                        autoComplete="current-password"
                                        placeholder={trans('Enter your password to change your email')}
                                    />
                                    <InputError className="mt-2" message={errors.current_password} />
                                </div>
                            ) : null}

                            {page.props.mustVerifyEmail && !user.email_verified_at ? (
                                <div>
                                    <p className="-mt-4 text-sm text-muted-foreground">
                                        {trans('Your email address is unverified.')}{' '}
                                        <Link
                                            href={send.url()}
                                            method="post"
                                            as="button"
                                            className="text-foreground underline decoration-neutral-300 underline-offset-4 transition-colors duration-300 ease-out hover:decoration-current! dark:decoration-neutral-500"
                                        >
                                            {trans('Click here to re-send the verification email.')}
                                        </Link>
                                    </p>

                                    {page.props.status === 'verification-link-sent' ? (
                                        <div className="mt-2 text-sm font-medium text-green-600">{trans('A new verification link has been sent to your email address.')}</div>
                                    ) : null}
                                </div>
                            ) : null}

                            <div className="flex items-center gap-4">
                                <Button disabled={processing} data-test="update-profile-button">
                                    {trans('Save')}
                                </Button>
                            </div>
                        </>
                    )}
                </Form>
            </div>

            <DeleteUser />
        </>
    );
}

Profile.layout = () => ({
    breadcrumbs: [
        {
            title: trans('Profile settings'),
            href: edit(),
        },
    ],
});
