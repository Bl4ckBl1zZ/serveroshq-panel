/** resources/js/components/ConnectedAccounts.vue */
import { useState } from 'react';
import ProviderLogo from '@/ui/components/ProviderLogo';
import Tile from '@/ui/components/workspace/Tile';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarLink2 as Link2 } from '@/ui/lib/solarIcons';

export type ConnectedAccount = {
    provider: string;
    label: string;
    connected: boolean;
    email: string | null;
    connectedAt: string | null;
    canDisconnect: boolean;
};

type Props = {
    accounts: ConnectedAccount[];
    hasPassword: boolean;
    /** Falls through to the Tile, like Vue's attribute fallthrough. */
    id?: string;
};

function since(iso: string | null): string {
    return iso
        ? new Date(iso).toLocaleDateString(undefined, {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
          })
        : '';
}

export default function ConnectedAccounts({ accounts, hasPassword, id }: Props) {
    const [busy, setBusy] = useState<string | null>(null);

    function disconnect(account: ConnectedAccount): void {
        setBusy(account.provider);
        router.delete(`/settings/connections/${account.provider}`, {
            preserveScroll: true,
            onFinish: () => setBusy(null),
        });
    }

    if (!accounts.length) {
        return null;
    }

    return (
        <Tile id={id} title={trans('Connected accounts')} description={trans('Sign in with Google or GitHub instead of a password.')} icon={Link2}>
            <ul className="flex flex-col divide-y divide-(--ds-divider)">
                {accounts.map((account) => (
                    <li key={account.provider} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-(--ds-border) bg-(--ds-panel)">
                            <ProviderLogo provider={account.provider} className="size-4.5" />
                        </span>
                        <div className="min-w-0 grow">
                            <p className="text-[13.5px]/5 font-medium">{account.label}</p>
                            {/* The date is in the browser's locale, so it can differ from the server render. */}
                            <p className="truncate text-[12.5px]/4.5 text-(--ds-text-muted)" suppressHydrationWarning>
                                {account.connected ? trans(':email · since :date', { email: account.email ?? trans('Connected'), date: since(account.connectedAt) }) : trans('Not connected')}
                            </p>
                        </div>
                        {!account.connected ? (
                            <a href={`/settings/connections/${account.provider}`} className={appButtonClasses('secondary', 'sm')}>
                                {trans('Connect')}
                            </a>
                        ) : (
                            <button
                                type="button"
                                className={appButtonClasses('secondary', 'sm')}
                                disabled={!account.canDisconnect || busy === account.provider}
                                title={account.canDisconnect ? undefined : trans('It’s your only way to sign in. Set a password or connect another account first.')}
                                onClick={() => disconnect(account)}
                            >
                                {busy === account.provider ? trans('Disconnecting…') : trans('Disconnect')}
                            </button>
                        )}
                    </li>
                ))}
            </ul>
            {!hasPassword ? (
                <p className="mt-4 text-[12.5px]/5 text-(--ds-text-muted)">
                    {trans('You signed up with :value and haven’t set a password. Set one above to sign in without it.', {
                        value: accounts.find((a) => a.connected)?.label ?? trans('an account'),
                    })}
                </p>
            ) : null}
        </Tile>
    );
}
