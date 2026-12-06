'use client';

/** resources/js/components/ContinueWithSso.vue */
import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import LastUsedPill from '@/ui/components/LastUsedPill';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { Spinner } from '@/ui/components/ui/spinner';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { useForm, usePage } from '@/ui/lib/inertia';
import { discover } from '@/ui/routes/sso';

type Props = {
    lastUsed?: string | null;
};

export default function ContinueWithSso({ lastUsed }: Props) {
    const page = usePage<{
        ssoSteer?: { workspace: string; url: string } | null;
        ssoSignIn?: boolean;
    }>();
    const ssoSteer = page.props.ssoSteer ?? null;
    const ssoSignIn = page.props.ssoSignIn ?? true;

    const [ssoOpen, setSsoOpen] = useState(false);
    const ssoForm = useForm({ email: '' });
    const ssoError = (ssoForm.errors as Record<string, string | undefined>).sso_email;

    function findSso(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        ssoForm.post(discover.url(), { preserveScroll: true });
    }

    function openSso(): void {
        setSsoOpen(true);
        const typed = (document.getElementById('email') as HTMLInputElement | null)?.value;
        if (typed && !ssoForm.data.email) ssoForm.setData('email', typed);
        // The field mounts with autoFocus (Vue focused it after nextTick).
    }

    if (ssoSignIn && !ssoOpen && !ssoSteer) {
        return (
            <button type="button" className={appButtonClasses('secondary', 'md', 'w-full')} onClick={openSso}>
                <KeyRound className="size-4" strokeWidth={1.75} />
                {trans('Continue with SSO') + ' '}
                {lastUsed === 'sso' ? <LastUsedPill /> : null}
            </button>
        );
    }

    if (!ssoOpen) return null;

    return (
        <form className="flex flex-col gap-2 rounded-lg border border-(--ds-border) p-3" noValidate onSubmit={findSso}>
            <Label htmlFor="sso-email" className="text-[13px]">
                {trans('Your work email')}
            </Label>
            <div className="flex gap-2">
                <Input
                    id="sso-email"
                    value={ssoForm.data.email}
                    onChange={(event) => ssoForm.setData('email', event.target.value)}
                    type="email"
                    autoComplete="email"
                    autoFocus
                    placeholder={trans('you@company.com')}
                    aria-invalid={!!ssoError}
                />
                <button type="submit" className={appButtonClasses('primary', 'md', 'shrink-0')} disabled={ssoForm.processing || !ssoForm.data.email.trim()}>
                    {ssoForm.processing ? <Spinner /> : null}
                    {trans('Continue')}
                </button>
            </div>
            <InputError message={ssoError} />
        </form>
    );
}
