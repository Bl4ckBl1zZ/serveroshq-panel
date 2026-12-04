/** resources/js/components/PasskeyRegister.vue */
import { usePasskeyRegister } from '@laravel/passkeys/react';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import { trans } from '@/ui/lib/i18n';

const getDefaultPasskeyName = () => {
    if (typeof navigator === 'undefined') {
        return '';
    }

    const ua = navigator.userAgent;

    const browser = [
        { pattern: /Edg|Edge/, name: 'Edge' },
        { pattern: /OPR|Opera|OPiOS/, name: 'Opera' },
        { pattern: /Firefox|FxiOS/, name: 'Firefox' },
        { pattern: /Chrome|CriOS/, name: 'Chrome' },
        { pattern: /Safari/, name: 'Safari' },
    ].find(({ pattern }) => pattern.test(ua))?.name;

    const os = [
        { pattern: /iPhone/, name: 'iPhone' },
        { pattern: /iPad|Macintosh(?=.*Mobile)/, name: 'iPad' },
        { pattern: /Android/, name: 'Android' },
        { pattern: /Mac/, name: 'Mac' },
        { pattern: /Windows/, name: 'Windows' },
    ].find(({ pattern }) => pattern.test(ua))?.name;

    return [browser, os].filter(Boolean).join(' on ') || '';
};

export default function PasskeyRegister({ onSuccess }: { onSuccess?: () => void }) {
    // The input only shows after a click, so the server's empty name never renders.
    const [name, setName] = useState(getDefaultPasskeyName);
    const [showForm, setShowForm] = useState(false);

    const { register, isLoading, error, isSupported } = usePasskeyRegister({
        onSuccess: () => {
            setName('');
            setShowForm(false);
            onSuccess?.();
        },
    });

    const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();

        if (!name.trim()) {
            return;
        }

        await register(name);
    };

    const handleCancel = () => {
        setShowForm(false);
        setName('');
    };

    if (!isSupported) {
        return <p className="text-[13px]/5 text-(--ds-text-muted)">{trans('This browser can’t use passkeys.')}</p>;
    }

    if (!showForm) {
        return (
            <AppButton onClick={() => setShowForm(true)}>
                <Plus className="size-3.5" strokeWidth={2} />
                {trans('Add a passkey')}
            </AppButton>
        );
    }

    return (
        <form className="flex flex-col gap-3" onSubmit={handleSubmit}>
            <div className="flex flex-col gap-1.5">
                <label htmlFor="passkey-name" className="text-[13px]/5 font-medium">
                    {trans('Name')}
                </label>
                <Input id="passkey-name" value={name} onChange={(e) => setName(e.target.value)} type="text" placeholder={trans('MacBook Pro, iPhone')} className="max-w-sm" autoFocus />
                <p className="text-xs text-(--ds-text-muted)">{trans('So you can tell your passkeys apart later.')}</p>
            </div>

            {error ? <InputError message={error} /> : null}

            <div className="flex gap-2">
                <AppButton type="submit" variant="primary" disabled={isLoading || !name.trim()}>
                    {isLoading ? trans('Waiting for your device…') : trans('Add passkey')}
                </AppButton>
                <AppButton variant="quiet" onClick={handleCancel}>
                    {trans('Cancel')}
                </AppButton>
            </div>
        </form>
    );
}
