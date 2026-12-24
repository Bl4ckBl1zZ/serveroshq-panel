/** resources/js/components/imports/ImportDialog.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import type { ImportPlatform, ImportSetup } from '@/ui/components/imports/types';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import importRoutes from '@/ui/routes/workspace/imports';

const statusLabel: Record<string, string> = {
    reading: 'Reading',
    ready: 'Ready to review',
    failed: 'Couldn’t read it',
};

const fields = ['url', 'api_key', 'file', 'passphrase', 'machine'];

const platforms: { value: ImportPlatform; label: string }[] = [
    { value: 'dokploy', label: 'Dokploy' },
    { value: 'coolify', label: 'Coolify' },
];

const nameOf = (platform: ImportPlatform): string => platforms.find((p) => p.value === platform)?.label ?? platform;

export default function ImportDialog({
    workspaceSlug,
    setup,
    machine,
    platform: wanted = null,
    open,
    onOpenChange,
}: {
    workspaceSlug: string;
    setup: ImportSetup | null;
    machine?: number | null;
    /** The platform to start on, when it's opened from a machine that runs one. */
    platform?: ImportPlatform | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const [platform, setPlatform] = useState<ImportPlatform>(wanted ?? 'dokploy');
    const [source, setSource] = useState<'api' | 'file'>('api');
    const [url, setUrl] = useState('');
    const [apiKey, setApiKey] = useState('');
    const [file, setFile] = useState<File | null>(null);
    const [passphrase, setPassphrase] = useState('');
    const [chosen, setChosen] = useState<number | null>(null);
    // Once someone picks, even Choose later, the dialog stops picking for them.
    const [picked, setPicked] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);

    const coolify = platform === 'coolify';
    const platformName = nameOf(platform);
    const running = (setup?.machines ?? []).filter((m) => m.platform === platform);
    const machineId = picked ? chosen : setup ? (machine ?? (running.length === 1 ? running[0].id : null)) : chosen;

    const machineOptions = [
        { value: 0, label: trans('Choose later') },
        ...(setup?.machines ?? []).map((m) => ({
            value: m.id,
            label: m.name,
            hint: m.platform ? trans('Runs :platform', { platform: nameOf(m.platform) }) : undefined,
        })),
    ];

    const ready = source === 'api' ? url.trim() !== '' && apiKey.trim() !== '' : file !== null && passphrase.length > 0;
    // An error that isn't about one field, such as an import that is still being read.
    const formError = Object.entries(errors).find(([key]) => !fields.includes(key))?.[1];

    // Secrets typed for one read are not kept for the next.
    useWatch(open, (isOpen) => {
        if (isOpen) return;
        setApiKey('');
        setPassphrase('');
        setFile(null);
        setErrors({});
    });

    function pickSource(value: 'api' | 'file'): void {
        // The file input is rebuilt when its tab comes back, empty: so is the file.
        if (value !== source) setFile(null);
        setSource(value);
    }

    function pickPlatform(value: ImportPlatform): void {
        if (value === platform) return;
        setPlatform(value);
        // Coolify is only read through its API.
        if (value === 'coolify') pickSource('api');
        setErrors({});
    }

    // Opened for a platform (from a machine that runs it), it starts on that one.
    useWatch(open ? wanted : null, (value) => {
        if (value) pickPlatform(value);
    });

    function importUrl(id: number): string {
        return onWorkspace(importRoutes.show({ workspace: workspaceSlug, import: id })).url;
    }

    function submit(): void {
        if (!ready || busy) return;
        const data: Record<string, string | number | File | null> = {
            platform,
            source,
            machine: machineId || null,
        };
        if (source === 'api') {
            data.url = url.trim();
            data.api_key = apiKey.trim();
        } else {
            data.file = file;
            data.passphrase = passphrase;
        }
        router.post(onWorkspace(importRoutes.store(workspaceSlug)).url, data, {
            forceFormData: source === 'file',
            onStart: () => {
                setBusy(true);
                setErrors({});
            },
            onError: (bag) => setErrors(bag as Record<string, string>),
            onSuccess: () => {
                onOpenChange(false);
                setApiKey('');
                setPassphrase('');
            },
            onFinish: () => setBusy(false),
        });
    }

    const sources = [
        { value: 'api', label: trans(':platform address', { platform: platformName }) },
        { value: 'file', label: trans('Export file') },
    ] as const;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-lg">
                <form
                    className="flex flex-col gap-4 p-5"
                    onSubmit={(e) => {
                        e.preventDefault();
                        submit();
                    }}
                >
                    <div className="flex flex-col gap-1">
                        <DialogTitle className="text-base/6 font-semibold">{trans('Import from another platform')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                            {trans('ServerOS reads your :platform projects and shows what each one becomes here. Nothing moves and nothing on your machines changes yet.', {
                                platform: platformName,
                            })}
                        </DialogDescription>
                    </div>

                    {setup?.imports.length ? (
                        <div className="flex flex-col gap-1.5" data-test="recent-imports">
                            <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('Recent imports')}</span>
                            <ul className="flex flex-col gap-1">
                                {setup.imports.map((item) => (
                                    <li key={item.id}>
                                        <Link href={importUrl(item.id)} className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-[13px]/5 hover:bg-(--ds-hover)">
                                            <span className="truncate">{item.label}</span>
                                            <span className="shrink-0 text-(--ds-text-muted)">{trans(statusLabel[item.status])}</span>
                                        </Link>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ) : null}

                    <div className="flex flex-col gap-1.5">
                        <span className="text-[13px]/5 font-medium">{trans('Import from')}</span>
                        <div className="ds-segments" aria-label={trans('Import from')} data-test="import-platform">
                            {platforms.map((option) => (
                                <button key={option.value} type="button" aria-pressed={platform === option.value} onClick={() => pickPlatform(option.value)}>
                                    {option.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {platform === 'dokploy' ? (
                        <div className="ds-segments" aria-label={trans('Read Dokploy from')}>
                            {sources.map((option) => (
                                <button key={option.value} type="button" aria-pressed={source === option.value} onClick={() => pickSource(option.value)}>
                                    {option.label}
                                </button>
                            ))}
                        </div>
                    ) : null}

                    {source === 'api' ? (
                        <>
                            <label className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 font-medium">{trans(':platform address', { platform: platformName })}</span>
                                <Input
                                    id="import-url"
                                    value={url}
                                    onChange={(e) => setUrl(e.target.value)}
                                    maxLength={500}
                                    autoComplete="off"
                                    placeholder={coolify ? 'https://coolify.example.com' : 'https://dokploy.example.com'}
                                />
                                {errors.url ? <span className="text-[12px]/4 text-(--ds-red)">{errors.url}</span> : null}
                            </label>
                            <label className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 font-medium">{coolify ? trans('API token') : trans('API key')}</span>
                                <Input
                                    id="import-key"
                                    value={apiKey}
                                    onChange={(e) => setApiKey(e.target.value)}
                                    type="password"
                                    maxLength={500}
                                    autoComplete="off"
                                />
                                <span className="text-[12px]/4 text-(--ds-text-muted)">
                                    {coolify
                                        ? trans(
                                              'In Coolify, turn on the API under Settings, Advanced, then make a token under Keys & Tokens, API tokens, with read and read:sensitive. ServerOS only reads with it.',
                                          )
                                        : trans('In Dokploy, go to Settings, Profile, API keys and make one as an owner or admin. ServerOS only reads with it.')}
                                </span>
                                {errors.api_key ? <span className="text-[12px]/4 text-(--ds-red)">{errors.api_key}</span> : null}
                            </label>
                        </>
                    ) : (
                        <>
                            <label className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 font-medium">{trans('Export file')}</span>
                                <input
                                    id="dokploy-file"
                                    type="file"
                                    accept=".dokploy,application/json"
                                    className="text-[13px]/5 file:mr-3 file:rounded-md file:border-0 file:bg-(--ds-hover) file:px-3 file:py-1.5 file:text-[13px] file:font-medium"
                                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                                />
                                <span className="text-[12px]/4 text-(--ds-text-muted)">
                                    {trans('In Dokploy, open the project and choose Export. It holds one project, without its data or backups.')}
                                </span>
                                {errors.file ? <span className="text-[12px]/4 text-(--ds-red)">{errors.file}</span> : null}
                            </label>
                            <label className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 font-medium">{trans('Passphrase')}</span>
                                <Input id="dokploy-passphrase" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} type="password" maxLength={500} autoComplete="off" />
                                {errors.passphrase ? <span className="text-[12px]/4 text-(--ds-red)">{errors.passphrase}</span> : null}
                            </label>
                        </>
                    )}

                    <div className="flex flex-col gap-1.5">
                        <span className="text-[13px]/5 font-medium">{trans('Move it to')}</span>
                        <SelectMenu
                            value={machineId ?? 0}
                            className="ds-raised-button h-9 w-full text-[13px]"
                            options={machineOptions}
                            aria-label={trans('Move it to')}
                            onValueChange={(value: number) => {
                                setChosen(value || null);
                                setPicked(true);
                            }}
                        />
                        {errors.machine ? <span className="text-[12px]/4 text-(--ds-red)">{errors.machine}</span> : null}
                    </div>

                    {formError ? (
                        <span className="text-[12px]/4 text-(--ds-red)" role="alert">
                            {formError}
                        </span>
                    ) : null}

                    <div className="flex justify-end gap-2">
                        <DashButton label={trans('Cancel')} onClick={() => onOpenChange(false)} />
                        <DashButton type="submit" variant="primary" label={busy ? trans('Starting…') : trans('Read :platform', { platform: platformName })} disabled={busy || !ready} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
