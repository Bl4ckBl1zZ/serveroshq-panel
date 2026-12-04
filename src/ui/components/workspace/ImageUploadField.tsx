/** resources/js/components/workspace/ImageUploadField.vue */
import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Spinner } from '@/ui/components/ui/spinner';
import AppButton from '@/ui/components/workspace/AppButton';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

type Props = {
    field: string;
    label: string;
    imageUrl: string | null;
    fallback: string;
    uploadUrl: string;
    removeUrl: string;
    shape?: 'square' | 'round';
    disabled?: boolean;
    hideLabel?: boolean;
    maxSize?: string;
    accept?: string;
    hint?: string;
    preserveState?: boolean;
};

export default function ImageUploadField({
    field,
    label,
    imageUrl,
    fallback,
    uploadUrl,
    removeUrl,
    shape = 'square',
    disabled = false,
    hideLabel = false,
    maxSize = '5 MB',
    accept = 'image/png,image/jpeg,image/webp,image/gif',
    hint = undefined,
    preserveState = false,
}: Props) {
    const page = usePage<{ errors: Record<string, string> }>();
    const fileInput = useRef<HTMLInputElement>(null);
    const [uploading, setUploading] = useState(false);

    function upload(event: ChangeEvent<HTMLInputElement>): void {
        const file = event.target.files?.[0];

        if (!file) {
            return;
        }

        router.post(
            uploadUrl,
            { [field]: file },
            {
                forceFormData: true,
                preserveScroll: true,
                preserveState,
                onStart: () => setUploading(true),
                onFinish: () => {
                    setUploading(false);

                    if (fileInput.current) {
                        fileInput.current.value = '';
                    }
                },
            },
        );
    }

    function remove(): void {
        router.delete(removeUrl, {
            preserveScroll: true,
            preserveState,
        });
    }

    return (
        <div className="flex flex-col gap-3">
            <span className={hideLabel ? 'sr-only' : 'text-[13px]/4 font-medium text-(--ds-text-secondary)'}>{label}</span>
            <div className="flex items-center gap-4">
                <div
                    className={cn(
                        'flex size-16 shrink-0 items-center justify-center overflow-hidden border border-(--ds-border-strong) bg-(--ds-hover) text-xl font-semibold text-(--ds-text-secondary)',
                        shape === 'round' ? 'rounded-full' : 'rounded-[10px]',
                    )}
                >
                    {imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={imageUrl} alt="" className="size-full object-cover" />
                    ) : (
                        <span aria-hidden="true">{fallback}</span>
                    )}
                </div>

                {!disabled ? (
                    <div className="flex flex-col gap-2">
                        <div className="flex items-center gap-2">
                            <label className={cn(appButtonClasses('secondary', 'xs'), 'focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--ds-ring)')}>
                                {uploading ? <Spinner /> : null}
                                {imageUrl ? trans('Replace') : trans('Upload')}
                                <input ref={fileInput} type="file" name={field} accept={accept} className="sr-only" disabled={uploading} onChange={upload} />
                            </label>
                            {imageUrl ? (
                                <AppButton variant="danger" size="xs" onClick={remove}>
                                    {' ' + trans('Remove') + ' '}
                                </AppButton>
                            ) : null}
                        </div>
                        <p className="text-xs/4 text-(--ds-text-muted)">
                            {' ' +
                                (hint ??
                                    trans('PNG, JPG, WebP or GIF, up to :maxSize.', {
                                        maxSize,
                                    })) +
                                ' '}
                        </p>
                    </div>
                ) : null}
            </div>
            <InputError message={page.props.errors?.[field]} />
        </div>
    );
}
