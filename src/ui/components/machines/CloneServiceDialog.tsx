/** resources/js/components/machines/CloneServiceDialog.vue */
import { useEffect, useEffectEvent, useState } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import { describe, errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import servicesRoutes from '@/ui/routes/workspace/machines/services';

/** v-model:open → open / onOpenChange; emit('started', jobId, name) → onStarted(jobId, name). */
type Props = {
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    machineId: number;
    serviceKey: string;
    displayName: string;
    defaults: { name: string; port: number };
    onStarted?: (jobId: string, name: string) => void;
};

const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';
const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function CloneServiceDialog({ open, onOpenChange, machineId, serviceKey, displayName, defaults, onStarted }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();

    const [name, setName] = useState('');
    const [reach, setReach] = useState<'port' | 'domain'>('port');
    const [port, setPort] = useState<number | string | undefined>(undefined);
    const [domain, setDomain] = useState('');
    const [copyData, setCopyData] = useState(true);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [processing, setProcessing] = useState(false);

    const onOpen = useEffectEvent(() => {
        setName(defaults.name);
        setReach('port');
        setPort(defaults.port);
        setDomain('');
        setCopyData(true);
        setErrors({});
    });

    useEffect(() => {
        if (!open) return;
        const start = setTimeout(onOpen);

        return () => clearTimeout(start);
    }, [open]);

    async function submit(): Promise<void> {
        setProcessing(true);
        setErrors({});
        try {
            const response = await fetch(
                onWorkspace(
                    servicesRoutes.clone({
                        workspace: page.props.workspace.slug,
                        machine: machineId,
                        service: serviceKey,
                    }),
                ).url,
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
                    },
                    body: JSON.stringify({
                        name: name.trim(),
                        port: reach === 'port' && port !== '' ? (port ?? null) : null,
                        domain: reach === 'domain' ? domain.trim() : null,
                        copy_data: copyData,
                    }),
                },
            );
            const body = await response.json().catch(() => ({}));
            if (response.status === 422) {
                setErrors(Object.fromEntries(Object.entries((body.errors ?? {}) as Record<string, string[]>).map(([key, messages]) => [key, messages[0]])));
                return;
            }
            if (!response.ok) {
                setErrors({
                    name: describe(response.status, body),
                });
                return;
            }
            onStarted?.(String(body.jobId), name.trim());
            onOpenChange?.(false);
        } catch (cause) {
            setErrors({ name: errorMessage(cause) });
        } finally {
            setProcessing(false);
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal max-h-[90dvh] gap-0 overflow-y-auto p-0 font-ui text-foreground sm:max-w-lg">
                <form
                    className="flex flex-col"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <div className="flex flex-col gap-1 px-5 pt-5">
                        <DialogTitle className="text-base/6 font-semibold">{trans('Clone :name', { name: displayName })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                            {trans('A copy to try things on, with the same image, command and environment. The original keeps running as it is.')}
                        </DialogDescription>
                    </div>

                    <div className="flex flex-col gap-4 p-5">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="clone-name" className={labelClass}>
                                {trans('Name')}
                            </label>
                            <Input id="clone-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={63} autoComplete="off" spellCheck={false} required />
                            <InputError message={errors.name} />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <span className={labelClass}>{trans('Reach it on')}</span>
                            <div className="ds-segments self-start" role="group" aria-label={trans('Reach it on')}>
                                <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={reach === 'port'} onClick={() => setReach('port')}>
                                    {trans('A port')}
                                </button>
                                <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={reach === 'domain'} onClick={() => setReach('domain')}>
                                    {trans('A domain')}
                                </button>
                            </div>
                            {reach === 'port' ? (
                                <>
                                    <Input
                                        value={port ?? ''}
                                        onChange={(event) => {
                                            const parsed = parseFloat(event.target.value);
                                            setPort(Number.isNaN(parsed) ? event.target.value : parsed);
                                        }}
                                        type="number"
                                        min="1024"
                                        max="65535"
                                        className="w-32"
                                        aria-label={trans('Port')}
                                    />
                                    <InputError message={errors.port} />
                                </>
                            ) : (
                                <>
                                    <Input
                                        value={domain}
                                        onChange={(event) => setDomain(event.target.value)}
                                        autoComplete="off"
                                        spellCheck={false}
                                        placeholder={trans('test.example.com')}
                                        aria-label={trans('Domain')}
                                        required
                                    />
                                    <p className="text-xs/4 text-(--ds-text-muted)">{trans('Point its DNS at this machine first. HTTPS is set up for you.')}</p>
                                    <InputError message={errors.domain} />
                                </>
                            )}
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <span className={labelClass}>{trans('Data')}</span>
                            <div className="ds-segments self-start" role="group" aria-label={trans('Data')}>
                                <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={copyData} onClick={() => setCopyData(true)}>
                                    {trans('Copy its data')}
                                </button>
                                <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={!copyData} onClick={() => setCopyData(false)}>
                                    {trans('Start empty')}
                                </button>
                            </div>
                            <p className="text-xs/4 text-(--ds-text-muted)">
                                {copyData
                                    ? trans('Its volumes and folders are copied as they are now. Databases are copied with their own dump tools.')
                                    : trans('Fresh volumes. Config files it mounts are still copied, so it can start.')}
                            </p>
                        </div>

                        <p className="rounded-md bg-(--ds-active) px-3 py-2 text-xs/4 text-(--ds-text-secondary)">
                            {trans('It joins the same networks, so it reaches the same databases and services as the original. If it shouldn’t write to them, change its settings once it’s running.')}
                        </p>
                    </div>

                    <div className="flex items-center gap-2 border-t border-(--ds-border) px-4 py-3">
                        <span className="grow" />
                        <AppButton size="sm" variant="quiet" onClick={() => onOpenChange?.(false)}>
                            {trans('Cancel')}
                        </AppButton>
                        <SubmitButton label={trans('Clone')} busyLabel={trans('Cloning…')} processing={processing} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
