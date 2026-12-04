/** resources/js/components/SignedInDevices.vue */
import { useState } from 'react';
import Tile from '@/ui/components/workspace/Tile';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarMonitor as Monitor } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';

export type SignedInDevice = {
    key: string;
    device: string | null;
    ip: string | null;
    lastActiveAt: string;
    current: boolean;
};

export default function SignedInDevices({ devices, id }: { devices: SignedInDevice[]; id?: string }) {
    const [busy, setBusy] = useState<string | null>(null);

    function signOut(key: string | null): void {
        setBusy(key ?? 'others');
        router.delete(key ? `/settings/sessions/${key}` : '/settings/sessions', {
            preserveScroll: true,
            onFinish: () => setBusy(null),
        });
    }

    return (
        <Tile
            id={id}
            title={trans('Signed-in devices')}
            description={trans('Where your account is signed in now. Sign out anything you don’t recognise, then change your password.')}
            icon={Monitor}
            actions={
                devices.some((d) => !d.current) ? (
                    <button type="button" className={appButtonClasses('secondary', 'sm')} disabled={busy !== null} onClick={() => signOut(null)}>
                        {busy === 'others' ? trans('Signing out…') : trans('Sign out everywhere else')}
                    </button>
                ) : undefined
            }
        >
            <ul className="flex flex-col divide-y divide-(--ds-divider)">
                {devices.map((device) => (
                    <li key={device.key} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                        <div className="min-w-0 grow">
                            <p className="text-[13.5px]/5 font-medium">
                                {device.device ?? trans('Unknown device')}
                                {device.current ? (
                                    <>
                                        {' '}
                                        <span className="ml-1.5 rounded-full bg-(--ds-green)/15 px-1.5 py-0.5 text-[11px] font-medium text-(--ds-green)">{trans('This device')}</span>
                                    </>
                                ) : null}
                            </p>
                            <p className="truncate text-[12.5px]/4.5 text-(--ds-text-muted)" suppressHydrationWarning>
                                {device.ip ?? ''} {device.ip ? '·' : ''}{' '}
                                {device.current
                                    ? trans('Active now')
                                    : trans('Last active :time', {
                                          time: timeAgo(device.lastActiveAt),
                                      })}
                            </p>
                        </div>
                        {!device.current ? (
                            <button type="button" className={appButtonClasses('secondary', 'sm')} disabled={busy !== null} onClick={() => signOut(device.key)}>
                                {busy === device.key ? trans('Signing out…') : trans('Sign out')}
                            </button>
                        ) : null}
                    </li>
                ))}
            </ul>
            {devices.length === 0 ? <p className="text-[13px]/5 text-(--ds-text-muted)">{trans('No other devices are signed in.')}</p> : null}
        </Tile>
    );
}
