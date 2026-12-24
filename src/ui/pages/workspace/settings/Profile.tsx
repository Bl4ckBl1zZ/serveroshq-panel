/** resources/js/pages/workspace/settings/Profile.vue */
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import ImageUploadField from '@/ui/components/workspace/ImageUploadField';
import SettingsRow from '@/ui/components/workspace/SettingsRow';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import Tile from '@/ui/components/workspace/Tile';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { getInitials } from '@/ui/composables/useInitials';
import { appButtonClasses } from '@/ui/lib/appButton';
import { blursIps, setBlurIps } from '@/ui/lib/blurIps';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, Link, router, useForm, useSharedPage } from '@/ui/lib/inertia';
import { SolarBell as Bell, SolarEyeOff as EyeOff, SolarMail as Mail, SolarTriangleAlert as TriangleAlert, SolarUserRound as UserRound } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import blurIpsRoutes from '@/ui/routes/blur-ips';
import marketingEmailsRoutes from '@/ui/routes/marketing-emails';
import { destroy as destroyProfile, update } from '@/ui/routes/profile';
import avatar from '@/ui/routes/profile/avatar';
import { send } from '@/ui/routes/verification';
import settingsRoutes from '@/ui/routes/workspace/settings';

type AlertEmails = 'all' | 'problems' | 'none';

type Props = {
    workspace: { slug: string };
    mustVerifyEmail: boolean;
    status?: string;
    notifications: {
        alertEmails: AlertEmails;
        weeklySummary: boolean;
        getsAlerts: boolean;
    };
    /** Whether they get ServerOS's emails about updates and offers; null where it isn't asked (self-hosted). */
    marketingEmails: boolean | null;
    deleteAccount: {
        hasPassword: boolean;
        email: string;
        goes: string[];
        blocking: string[];
        support: string;
    };
};

const alertChoices = [
    ['all', 'Everything'],
    ['problems', 'Only problems'],
    ['none', 'None'],
] as const;

export default function Profile({ workspace, mustVerifyEmail, status, notifications, marketingEmails, deleteAccount }: Props) {
    const [confirmingDelete, setConfirmingDelete] = useState(false);
    const deleteForm = useForm({ password: '', confirmation: '' });
    const canConfirm = deleteAccount.hasPassword ? deleteForm.data.password !== '' : deleteForm.data.confirmation === deleteAccount.email;

    function submitDelete(e: FormEvent): void {
        e.preventDefault();
        const route = destroyProfile();
        deleteForm.submit(route.method as 'delete', route.url, {
            preserveScroll: true,
            onFinish: () => deleteForm.reset('password'),
        });
    }

    const notify = useForm<{ alert_emails: AlertEmails; weekly_summary: boolean }>({
        alert_emails: notifications.alertEmails,
        weekly_summary: notifications.weeklySummary,
    });

    function saveNotifications(): void {
        notify.put(onWorkspace(settingsRoutes.notifications(workspace.slug)).url, {
            preserveScroll: true,
            onSuccess: () => toast.success(trans('Saved')),
        });
    }

    const [news, setNews] = useState(marketingEmails === true);
    const savingNews = useRef(false);

    function saveNews(on: boolean): void {
        // One save at a time, so the switch always ends on what the server kept.
        if (savingNews.current) return;
        savingNews.current = true;
        let saved = false;
        setNews(on);
        router.put(
            marketingEmailsRoutes.update.url(),
            { on },
            {
                preserveScroll: true,
                preserveState: true,
                onSuccess: () => {
                    saved = true;
                    toast.success(trans('Saved'));
                },
                onError: () => {
                    toast.error(trans('Couldn’t save that. Try again.'));
                },
                // A lost connection ends here too, without onError.
                onFinish: () => {
                    savingNews.current = false;
                    if (!saved) setNews(!on);
                },
            },
        );
    }

    const page = useSharedPage();
    const user = page.props.auth.user;

    const [blurIps, setBlur] = useState(() => blursIps(page.props));

    function saveBlurIps(on: boolean): void {
        setBlur(on);
        setBlurIps(user.id, on);
        router.put(
            blurIpsRoutes.update.url(),
            { blur: on },
            {
                preserveScroll: true,
                preserveState: true,
                onSuccess: () => {
                    toast.success(trans('Saved'));
                },
                onError: () => {
                    setBlur(!on);
                    setBlurIps(user.id, !on);
                    toast.error(trans('Couldn’t save that. Try again.'));
                },
            },
        );
    }

    return (
        <>
            <Head title={trans('Profile')} />

            <Tile id="profile" title={trans('Your profile')} description={trans('Shown to people in every workspace you belong to.')} icon={UserRound}>
                <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
                    <SettingsRow label={trans('Profile picture')} wide>
                        <ImageUploadField
                            field="avatar"
                            label={trans('Profile picture')}
                            hideLabel
                            shape="round"
                            imageUrl={user.avatar ?? null}
                            fallback={getInitials(user.name)}
                            uploadUrl={avatar.update().url}
                            removeUrl={avatar.destroy().url}
                        />
                    </SettingsRow>

                    <Form {...update.form()} options={{ preserveScroll: true }} className="contents">
                        {({ errors, processing, recentlySuccessful }) => (
                            <>
                                <SettingsRow label={trans('Name')} inputId="name">
                                    <Input id="name" name="name" defaultValue={user.name} required autoComplete="name" />
                                    <InputError message={errors.name} />
                                </SettingsRow>

                                <SettingsRow label={trans('Email address')} inputId="email">
                                    <Input id="email" type="email" name="email" defaultValue={user.email} required autoComplete="username" />
                                    <InputError message={errors.email} />

                                    {mustVerifyEmail && !user.email_verified_at ? (
                                        <div className="text-[13px]/5 text-(--ds-text-muted)">
                                            {' ' + trans('Your email address is unverified.')}{' '}
                                            <Link href={send.url()} method="post" as="button" className="text-(--ds-text) underline underline-offset-4">
                                                {` ${trans('Re-send the verification email.')} `}
                                            </Link>
                                            {status === 'verification-link-sent' ? (
                                                <p className="mt-2 font-medium text-emerald-700 dark:text-emerald-400">{` ${trans('A new verification link has been sent.')} `}</p>
                                            ) : null}
                                        </div>
                                    ) : null}
                                </SettingsRow>

                                <div className="flex justify-end md:col-span-2">
                                    <SubmitButton processing={processing} done={recentlySuccessful} />
                                </div>
                            </>
                        )}
                    </Form>
                </div>
            </Tile>

            <Tile id="screen-sharing" title={trans('Screen sharing')} description={trans('Only for you, in every workspace.')} icon={EyeOff}>
                <div className="flex items-center justify-between gap-4">
                    <span className="flex flex-col">
                        <span className="text-[13px]/5 font-medium">{trans('Blur IP addresses')}</span>
                        <span className="text-xs/4 text-(--ds-text-muted)">
                            {trans('Blurs IP addresses across the dashboard, for screenshots and screen shares. Copying one still copies the real address.')}
                        </span>
                    </span>
                    <ToggleSwitch value={blurIps} label={trans('Blur IP addresses')} onValueChange={saveBlurIps} />
                </div>
            </Tile>

            <Tile id="emails" title={trans('Your emails from this workspace')} description={trans('Only for you; everyone chooses their own.')} icon={Bell}>
                <div className="flex flex-col gap-6">
                    <div className="flex flex-col gap-2">
                        <span className="text-[13px]/5 font-medium">{trans('Alert emails')}</span>
                        <div className="ds-segments self-start" role="group" aria-label={trans('Alert emails')}>
                            {alertChoices.map(([value, label]) => (
                                <button
                                    key={value}
                                    type="button"
                                    className="cursor-pointer"
                                    aria-pressed={notify.data.alert_emails === value}
                                    disabled={!notifications.getsAlerts}
                                    onClick={() => {
                                        notify.setData('alert_emails', value);
                                        saveNotifications();
                                    }}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                        <span className="text-xs/4 text-(--ds-text-muted)">
                            {notifications.getsAlerts
                                ? trans('“Only problems” skips the “it’s back” and “good news” emails. The workspace webhook still gets everything.')
                                : trans('Alerts go to owners and admins; ask one to change your role if you need them.')}
                        </span>
                    </div>
                    <div className="flex items-center justify-between gap-4">
                        <span className="flex flex-col">
                            <span className="text-[13px]/5 font-medium">{trans('Weekly summary')}</span>
                            <span className="text-xs/4 text-(--ds-text-muted)">{` ${trans('Monday morning: uptime, incidents, deploys, backups, and what needs attention.')} `}</span>
                        </span>
                        <ToggleSwitch
                            value={notify.data.weekly_summary}
                            label={trans('Weekly summary')}
                            onValueChange={(on) => {
                                notify.setData('weekly_summary', on);
                                saveNotifications();
                            }}
                        />
                    </div>
                </div>
            </Tile>

            {marketingEmails !== null ? (
                <Tile id="news" title={trans('Emails from ServerOS')} description={trans('Only for you, in every workspace.')} icon={Mail}>
                    <div className="flex items-center justify-between gap-4">
                        <span className="flex flex-col">
                            <span className="text-[13px]/5 font-medium">{trans('Updates and offers')}</span>
                            <span className="text-xs/4 text-(--ds-text-muted)">
                                {trans('Occasional emails about ServerOS updates, new features, community events and exclusive offers.')}
                            </span>
                        </span>
                        <ToggleSwitch value={news} label={trans('Updates and offers')} onValueChange={saveNews} />
                    </div>
                </Tile>
            ) : null}

            <Tile id="delete-account" title={trans('Delete your account')} description={trans("Actions here can't be undone.")} icon={TriangleAlert} danger>
                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex max-w-xl flex-col gap-1">
                        <h3 className="text-[13px]/5 font-medium">{trans('Delete account and data')}</h3>
                        <p className="text-[13px]/5 text-(--ds-text-muted)">
                            {trans(
                                'Permanently deletes your account: your profile, sign-ins, passkeys, API keys and your place in every workspace. Nothing on your machines is touched.',
                            )}
                            {deleteAccount.goes.length ? ' ' + trans('Workspaces only you are in go with it: :names.', { names: deleteAccount.goes.join(', ') }) : null}
                        </p>
                        {deleteAccount.blocking.length ? (
                            <p className="mt-1 text-[13px]/5 text-(--ds-amber)">
                                {trans('You own :names, which other people are in. Delete it, or email :address to hand it over, first.', {
                                    names: deleteAccount.blocking.join(', '),
                                    address: deleteAccount.support,
                                })}
                            </p>
                        ) : null}
                    </div>
                    <button
                        type="button"
                        disabled={deleteAccount.blocking.length > 0}
                        className={appButtonClasses(
                            'secondary',
                            'sm',
                            'border-(--ds-red)/30 text-(--ds-red) hover:border-(--ds-red)/60 hover:bg-(--ds-red)/10 disabled:cursor-not-allowed disabled:opacity-50',
                        )}
                        onClick={() => setConfirmingDelete(true)}
                    >
                        {trans('Delete account')}
                    </button>
                </div>
            </Tile>

            <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Delete your account?')}</DialogTitle>
                        <DialogDescription>{trans('Your account and its data are deleted for good, and you’re signed out everywhere. This can’t be undone.')}</DialogDescription>
                    </DialogHeader>
                    <form className="flex flex-col gap-4" onSubmit={submitDelete}>
                        {deleteAccount.hasPassword ? (
                            <div className="grid gap-2">
                                <label htmlFor="delete-password" className="text-[13px]/5">
                                    {trans('Your password')}
                                </label>
                                <Input
                                    id="delete-password"
                                    value={deleteForm.data.password}
                                    onChange={(e) => deleteForm.setData('password', e.target.value)}
                                    type="password"
                                    autoComplete="current-password"
                                />
                                <InputError message={deleteForm.errors.password} />
                            </div>
                        ) : (
                            <div className="grid gap-2">
                                <label htmlFor="delete-confirmation" className="text-[13px]/5">
                                    {' ' + trans('Type')} <span className="font-ui-mono text-(--ds-text)">{deleteAccount.email}</span> {trans('to confirm.') + ' '}
                                </label>
                                <Input
                                    id="delete-confirmation"
                                    value={deleteForm.data.confirmation}
                                    onChange={(e) => deleteForm.setData('confirmation', e.target.value)}
                                    autoComplete="off"
                                    autoCapitalize="off"
                                    spellCheck="false"
                                    className="font-ui-mono"
                                />
                                <InputError message={deleteForm.errors.confirmation} />
                            </div>
                        )}
                        <InputError message={(deleteForm.errors as Record<string, string>).account} />
                        <div className="flex justify-end gap-2">
                            <AppButton size="sm" onClick={() => setConfirmingDelete(false)}>
                                {` ${trans('Cancel')} `}
                            </AppButton>
                            <DangerButton label={trans('Delete account')} processing={deleteForm.processing} disabled={!deleteForm.processing && !canConfirm} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
