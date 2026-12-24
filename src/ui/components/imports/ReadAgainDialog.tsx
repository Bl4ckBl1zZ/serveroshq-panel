/** resources/js/components/imports/ReadAgainDialog.vue */
import { useState } from 'react';
import type { FormEvent } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import type { ImportSummary } from '@/ui/components/imports/types';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import importRoutes from '@/ui/routes/workspace/imports';

export default function ReadAgainDialog({
    workspaceSlug,
    summary,
    open,
    onOpenChange,
}: {
    workspaceSlug: string;
    summary: ImportSummary;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const [apiKey, setApiKey] = useState('');
    const [file, setFile] = useState<File | null>(null);
    const [passphrase, setPassphrase] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);

    const api = summary.source === 'api';
    const coolify = summary.platform === 'coolify';
    const ready = api ? apiKey.trim() !== '' : file !== null && passphrase.length > 0;

    // Nothing typed for one read is kept for the next.
    useWatch(open, (isOpen) => {
        if (isOpen) return;
        setApiKey('');
        setPassphrase('');
        setFile(null);
        setErrors({});
    });

    function submit(event: FormEvent): void {
        event.preventDefault();
        if (!ready || busy) return;
        const data: Record<string, string | File | null> = api ? { api_key: apiKey.trim() } : { file, passphrase };
        router.post(onWorkspace(importRoutes.read({ workspace: workspaceSlug, import: summary.id })).url, data, {
            forceFormData: !api,
            preserveScroll: true,
            onStart: () => {
                setBusy(true);
                setErrors({});
            },
            onError: (bag) => setErrors(bag as Record<string, string>),
            onSuccess: () => onOpenChange(false),
            onFinish: () => setBusy(false),
        });
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-lg">
                <form className="flex flex-col gap-4 p-5" onSubmit={submit}>
                    <div className="flex flex-col gap-1">
                        <DialogTitle className="text-base/6 font-semibold">{trans('Read it again?')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                            {api
                                ? trans('ServerOS reads :address again, so what you changed in :platform shows here. It doesn’t keep the key, so it needs one again.', {
                                      address: summary.label,
                                      platform: coolify ? 'Coolify' : 'Dokploy',
                                  })
                                : trans('ServerOS reads a new export of the project, so what you changed in Dokploy shows here.')}
                        </DialogDescription>
                    </div>

                    {api ? (
                        <label className="flex flex-col gap-1.5">
                            <span className="text-[13px]/5 font-medium">{coolify ? trans('API token') : trans('API key')}</span>
                            <Input id="import-read-key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} type="password" maxLength={500} autoComplete="off" />
                            <span className="text-[12px]/4 text-(--ds-text-muted)">
                                {coolify
                                    ? trans(
                                          'In Coolify, turn on the API under Settings, Advanced, then make a token under Keys & Tokens, API tokens, with read and read:sensitive. ServerOS only reads with it.',
                                      )
                                    : trans('In Dokploy, go to Settings, Profile, API keys and make one as an owner or admin. ServerOS only reads with it.')}
                            </span>
                            {errors.api_key ? <span className="text-[12px]/4 text-(--ds-red)">{errors.api_key}</span> : null}
                        </label>
                    ) : (
                        <>
                            <label className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 font-medium">{trans('Export file')}</span>
                                <input
                                    id="dokploy-read-file"
                                    type="file"
                                    accept=".dokploy,application/json"
                                    className="text-[13px]/5 file:mr-3 file:rounded-md file:border-0 file:bg-(--ds-hover) file:px-3 file:py-1.5 file:text-[13px] file:font-medium"
                                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                                />
                                {errors.file ? <span className="text-[12px]/4 text-(--ds-red)">{errors.file}</span> : null}
                            </label>
                            <label className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 font-medium">{trans('Passphrase')}</span>
                                <Input
                                    id="dokploy-read-passphrase"
                                    value={passphrase}
                                    onChange={(e) => setPassphrase(e.target.value)}
                                    type="password"
                                    maxLength={500}
                                    autoComplete="off"
                                />
                                {errors.passphrase ? <span className="text-[12px]/4 text-(--ds-red)">{errors.passphrase}</span> : null}
                            </label>
                        </>
                    )}

                    {errors.import ? <span className="text-[12px]/4 text-(--ds-red)">{errors.import}</span> : null}

                    <div className="flex justify-end gap-2">
                        <DashButton label={trans('Cancel')} disabled={busy} onClick={() => onOpenChange(false)} />
                        <DashButton type="submit" variant="primary" label={busy ? trans('Starting…') : trans('Read again')} disabled={busy || !ready} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
