'use client';

/** resources/js/components/machines/ConsolePasskeyUnlock.vue */
import { usePasskeyVerify } from '@laravel/passkeys/react';
import InputError from '@/ui/components/InputError';
import { Spinner } from '@/ui/components/ui/spinner';
import AppButton from '@/ui/components/workspace/AppButton';
import { trans } from '@/ui/lib/i18n';
import { SolarKeyRound as KeyRound } from '@/ui/lib/solarIcons';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import { confirmOptions } from '@/ui/routes/passkey';

export default function ConsolePasskeyUnlock({ primary = false, onUnlocked }: { primary?: boolean; onUnlocked: () => void }) {
    const { verify, isLoading, error, isSupported } = usePasskeyVerify({
        routes: {
            options: confirmOptions.url(),
            submit: workspacePath('/console/unlock/passkey'),
        },
        onSuccess: () => onUnlocked(),
    });

    if (!isSupported) return null;

    return (
        <div className="flex flex-col items-center gap-2">
            <AppButton variant={primary ? 'primary' : 'secondary'} size="sm" disabled={isLoading} onClick={() => void verify()}>
                {isLoading ? <Spinner /> : <KeyRound className="size-4" />}
                {isLoading ? trans('Checking…') : trans('Use a passkey')}
            </AppButton>
            <InputError message={error ?? undefined} />
        </div>
    );
}
