/** resources/js/components/workspace/SsoEncryptionPanel.vue */
import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import AppButton from '@/ui/components/workspace/AppButton';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarDownload as Download } from '@/ui/lib/solarIcons';
import { shortDate } from '@/ui/lib/timeAgo';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import type { SsoConnection, SsoOwnCertificate } from './sso';

type Props = {
    connection: SsoConnection;
    /** v-model:required */
    required: boolean;
    onRequiredChange: (value: boolean) => void;
};

export default function SsoEncryptionPanel({ connection, required, onRequiredChange }: Props) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    function startRotation(): void {
        setError(null);
        setBusy(true);
        router.post(
            workspacePath(`/settings/sso/${connection.uid}/rotation`),
            {},
            {
                preserveScroll: true,
                onError: (e) => setError(e.rotation ?? null),
                onFinish: () => setBusy(false),
            },
        );
    }

    function finishRotation(): void {
        if (!window.confirm(trans('Finish the rotation? Assertions encrypted to the old certificate stop working. Do this once your identity provider uses the new one.'))) return;
        setError(null);
        setBusy(true);
        router.delete(workspacePath(`/settings/sso/${connection.uid}/rotation`), {
            preserveScroll: true,
            onError: (e) => setError(e.rotation ?? null),
            onFinish: () => setBusy(false),
        });
    }

    function download(use: 'encryption' | 'next' | 'signing'): string {
        return workspacePath(`/settings/sso/${connection.uid}/certificate?use=${use}`);
    }

    const certificates: { key: 'encryption' | 'next'; label: string; cert: SsoOwnCertificate }[] = [];
    if (connection.encryptionCertificate) {
        certificates.push({
            key: 'encryption',
            label: connection.nextEncryptionCertificate ? trans('Current certificate') : trans('Encryption certificate'),
            cert: connection.encryptionCertificate,
        });
    }
    if (connection.nextEncryptionCertificate) {
        certificates.push({
            key: 'next',
            label: trans('Next certificate'),
            cert: connection.nextEncryptionCertificate,
        });
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-6">
                <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-[13px]/5 font-medium">{trans('Require encrypted assertions')}</span>
                    <span className="text-[12.5px]/5 text-(--ds-text-muted)">
                        {trans(
                            'Your identity provider encrypts each sign-in to the certificate below, so only ServerOS can read it. Off, encrypted ones still work, and plain ones do too.',
                        )}
                    </span>
                </div>
                <ToggleSwitch value={required} label={trans('Require encrypted assertions')} onValueChange={onRequiredChange} />
            </div>

            <div className="ds-tile ds-tile-rows flex flex-col">
                {certificates.map((item) => (
                    <div key={item.key} className="ds-tile-row flex flex-col gap-1 px-4 py-3">
                        <div className="flex items-center justify-between gap-3">
                            <span className="text-[13px]/5 font-medium">{item.label}</span>
                            <a href={download(item.key)} className={appButtonClasses('quiet', 'xs')} download>
                                <Download className="size-3.5" strokeWidth={1.75} />
                                {trans('Download PEM')}
                            </a>
                        </div>
                        <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-[12px]/5">
                            <dt className="text-(--ds-text-muted)">SHA-256</dt>
                            <dd className="font-ui-mono text-[11.5px] break-all">{item.cert.sha256}</dd>
                            <dt className="text-(--ds-text-muted)">SHA-1</dt>
                            <dd className="font-ui-mono text-[11.5px] break-all">{item.cert.sha1}</dd>
                            <dt className="text-(--ds-text-muted)">{trans('Expires')}</dt>
                            <dd>{shortDate(item.cert.expiresAt)}</dd>
                        </dl>
                    </div>
                ))}
                <div className="ds-tile-row flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <span className="text-[12.5px]/5 text-(--ds-text-faint)">
                        {connection.nextEncryptionCertificate
                            ? trans('Both certificates work while you swap. Upload the next one to your identity provider, then finish.')
                            : trans('To change certificates, start a rotation: the new one sits next to this one in our metadata until you finish.')}
                    </span>
                    {!connection.nextEncryptionCertificate ? (
                        <AppButton size="xs" disabled={busy} onClick={startRotation}>
                            {trans('Start rotation')}
                        </AppButton>
                    ) : (
                        <AppButton size="xs" disabled={busy} onClick={finishRotation}>
                            {trans('Finish rotation')}
                        </AppButton>
                    )}
                </div>
            </div>
            <InputError message={error ?? undefined} />
        </div>
    );
}
