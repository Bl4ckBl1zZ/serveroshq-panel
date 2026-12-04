/** resources/js/components/workspace/BackupDestinationDialog.vue */
import { siBackblaze, siCloudflare, siDigitalocean, siHetzner, siWasabi } from 'simple-icons';
import type { SimpleIcon } from 'simple-icons';
import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import type { StorageShortcut } from '@/ui/components/integrations/storage';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import MorphHeight from '@/ui/components/workspace/MorphHeight';
import PickerMenu from '@/ui/components/workspace/PickerMenu';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarCloud as Cloud, SolarHardDrive as HardDrive } from '@/ui/lib/solarIcons';
import { Transition } from '@/ui/lib/transition';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

export type BackupDestination = {
    id: number;
    name: string;
    type: 's3' | 'machine';
    where: string;
    machineId: number | null;
    status: 'ready' | 'setting_up' | 'failed';
    statusMessage: string | null;
    machines: number;
    settings: {
        endpoint: string;
        region: string;
        bucket: string;
        prefix: string;
        pathStyle: boolean;
        accessKey: string;
    } | null;
};

type Props = {
    machines: { id: number; name: string; online: boolean }[];
    editing?: BackupDestination | null;
    initialType?: 's3' | 'machine';
    storage?: StorageShortcut[];
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

type Provider = {
    value: string;
    label: string;
    region: string;
    endpoint: (region: string) => string;
    pathStyle: boolean;
    regionHint?: string;
    logo?: SimpleIcon;
    tile?: string;
};

type Form = {
    name: string;
    endpoint: string;
    region: string;
    bucket: string;
    access_key: string;
    secret_key: string;
    prefix: string;
    path_style: boolean;
    machine_id: number | null;
};

const blank: Form = { name: '', endpoint: '', region: '', bucket: '', access_key: '', secret_key: '', prefix: '', path_style: false, machine_id: null };

function providerList(): Provider[] {
    return [
        { value: 'aws', label: trans('Amazon S3'), region: 'eu-west-2', endpoint: (r) => `s3.${r}.amazonaws.com`, pathStyle: false },
        { value: 'r2', logo: siCloudflare, label: trans('Cloudflare R2'), region: 'auto', endpoint: () => '', pathStyle: true },
        { value: 'b2', logo: siBackblaze, label: trans('Backblaze B2'), region: 'us-west-004', endpoint: (r) => `s3.${r}.backblazeb2.com`, pathStyle: true },
        {
            value: 'hetzner',
            logo: siHetzner,
            label: trans('Hetzner'),
            region: 'fsn1',
            endpoint: (r) => `${r}.your-objectstorage.com`,
            pathStyle: true,
            regionHint: trans('fsn1, nbg1 or hel1'),
        },
        {
            value: 'spaces',
            logo: siDigitalocean,
            label: trans('DigitalOcean Spaces'),
            tile: trans('DigitalOcean'),
            region: 'ams3',
            endpoint: (r) => `${r}.digitaloceanspaces.com`,
            pathStyle: false,
        },
        { value: 'wasabi', logo: siWasabi, label: trans('Wasabi'), region: 'eu-central-1', endpoint: (r) => `s3.${r}.wasabisys.com`, pathStyle: false },
        { value: 'other', label: trans('Other'), region: 'us-east-1', endpoint: () => '', pathStyle: true },
    ];
}

const labelClass = 'text-[12.5px]/4 text-(--ds-text-muted)';

export default function BackupDestinationDialog({ machines, editing = null, initialType, storage, open = false, onOpenChange }: Props) {
    const providers = providerList();
    const [type, setType] = useState<'s3' | 'machine'>('s3');
    const [provider, setProvider] = useState('aws');
    const [form, setForm] = useState<Form>(blank);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [showEndpoint, setShowEndpoint] = useState(false);
    const [processing, setProcessing] = useState(false);

    const presetOf = (value: string): Provider => providers.find((p) => p.value === value) ?? providers[0];
    const preset = presetOf(provider);
    const shortcutKey = ({ b2: 'backblaze', r2: 'r2' } as Record<string, string>)[provider];
    const shortcut = storage?.find((item) => item.key === shortcutKey) ?? null;

    const setOpen = (value: boolean) => onOpenChange?.(value);
    const update = (change: Partial<Form>) => setForm((current) => ({ ...current, ...change }));
    const presetFields = (chosen: Provider): Partial<Form> => ({ region: chosen.region, endpoint: chosen.endpoint(chosen.region), path_style: chosen.pathStyle });

    function useShortcut(): void {
        if (!shortcut) return;
        setOpen(false);
        router.visit(workspacePath(shortcut.accounts[0]?.href ?? shortcut.connect));
    }

    useWatch(open, (isOpen) => {
        if (!isOpen) return;

        setErrors({});
        setShowEndpoint(false);
        setType(editing?.type ?? initialType ?? 's3');

        if (editing?.settings) {
            setProvider('other');
            setForm((current) => ({
                ...current,
                name: editing.name,
                endpoint: editing.settings!.endpoint,
                region: editing.settings!.region,
                bucket: editing.settings!.bucket,
                access_key: editing.settings!.accessKey,
                secret_key: '',
                prefix: editing.settings!.prefix,
                path_style: editing.settings!.pathStyle,
            }));
        } else if (editing) {
            setForm((current) => ({ ...current, name: editing.name }));
        } else {
            setProvider('aws');
            setForm({ ...blank, machine_id: machines.find((m) => m.online)?.id ?? null, ...presetFields(presetOf('aws')) });
        }
    });

    const endpointNeeded = !!editing || showEndpoint || ['r2', 'other'].includes(provider);

    const machineOptions = machines.map((machine) => ({
        value: machine.id as number | null,
        label: machine.name,
        hint: machine.online ? undefined : trans('Offline'),
        disabled: !machine.online,
    }));

    function pickProvider(value: string): void {
        setProvider(value);
        update(presetFields(presetOf(value)));
    }

    function onRegion(): void {
        const endpoint = preset.endpoint(form.region.trim());
        if (endpoint) update({ endpoint });
    }

    const chosenMachine = machines.find((m) => m.id === form.machine_id);

    const placeholderName =
        type === 's3'
            ? `${preset.value === 'other' ? 'Bucket' : preset.label}${form.bucket ? ` (${form.bucket})` : ''}`
            : chosenMachine
              ? `${chosenMachine.name} backups`
              : trans('Backup machine');

    function submit(): void {
        const payload = { ...form, type, name: form.name.trim() || placeholderName };
        const options = {
            preserveScroll: true,
            preserveState: true,
            onStart: () => setProcessing(true),
            onFinish: () => setProcessing(false),
            onError: (bag: Record<string, string>) => setErrors(bag),
            onSuccess: () => setOpen(false),
        };

        if (editing) {
            router.put(workspacePath(`/backup-destinations/${editing.id}`), payload, options);
        } else {
            router.post(workspacePath('/backup-destinations'), payload, options);
        }
    }

    const kinds = [
        { value: 's3' as const, label: trans('S3 bucket'), icon: Cloud },
        { value: 'machine' as const, label: trans('Another machine'), icon: HardDrive },
    ];

    const s3Fields = (
        <div key="s3" className="flex flex-col gap-4">
            {!editing ? (
                <div className="flex flex-col gap-1.5">
                    <span className={labelClass}>{trans('Provider')}</span>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3" role="radiogroup" aria-label={trans('Provider')}>
                        {providers.map((option) => (
                            <button
                                key={option.value}
                                type="button"
                                role="radio"
                                aria-checked={provider === option.value}
                                className={cn(
                                    'flex h-9 cursor-pointer items-center gap-2 rounded-[8px] border px-2.5 text-left text-[13px]/4 transition-colors',
                                    provider === option.value
                                        ? 'border-(--ds-text-muted) bg-(--ds-subtle) text-(--ds-text)'
                                        : 'border-(--ds-border) text-(--ds-text-secondary) hover:border-(--ds-border-hover) hover:text-(--ds-text)',
                                )}
                                onClick={() => pickProvider(option.value)}
                            >
                                {option.logo ? (
                                    <svg viewBox="0 0 24 24" className="size-3.5 shrink-0" style={{ color: `#${option.logo.hex}` }} fill="currentColor" aria-hidden="true">
                                        <path d={option.logo.path} />
                                    </svg>
                                ) : (
                                    <Cloud className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.75} aria-hidden="true" />
                                )}
                                <span className="truncate">{option.tile ?? option.label}</span>
                            </button>
                        ))}
                    </div>
                </div>
            ) : null}

            {shortcut && !editing ? (
                <div className="flex items-center gap-3 rounded-[10px] bg-(--ds-subtle) px-3 py-2.5 ring-1 ring-(--ds-border)">
                    <p className="min-w-0 flex-1 text-[12.5px]/4.5 text-(--ds-text-secondary)">
                        {shortcut.accounts.length
                            ? trans('ServerOS can make the bucket and a key that only reaches it in :account.', { account: shortcut.accounts[0].label })
                            : trans('Connect your :provider account and ServerOS makes the bucket and a key that only reaches it.', { provider: shortcut.name })}
                    </p>
                    <AppButton size="sm" onClick={useShortcut}>
                        {shortcut.accounts.length ? trans('Set it up for me') : trans('Connect :provider', { provider: shortcut.name })}
                    </AppButton>
                </div>
            ) : null}

            <div className={cn('grid gap-4', endpointNeeded ? 'sm:grid-cols-[1fr_9rem]' : '')}>
                {endpointNeeded ? (
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="dest-endpoint" className={labelClass}>
                            {trans('Endpoint')}
                        </label>
                        <Input
                            id="dest-endpoint"
                            value={form.endpoint}
                            onChange={(event) => update({ endpoint: event.target.value })}
                            placeholder={provider === 'r2' ? '<account id>.r2.cloudflarestorage.com' : 's3.example.com'}
                            autoComplete="off"
                            spellCheck={false}
                            className="font-ui-mono text-[13px]"
                            required
                        />
                        <InputError message={errors.endpoint} />
                    </div>
                ) : null}
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="dest-region" className={labelClass}>
                        {trans('Region')}
                    </label>
                    <Input
                        id="dest-region"
                        value={form.region}
                        onChange={(event) => update({ region: event.target.value })}
                        onBlur={onRegion}
                        placeholder={preset.regionHint ?? 'us-east-1'}
                        autoComplete="off"
                        spellCheck={false}
                        className="font-ui-mono text-[13px]"
                        required
                    />
                    {!endpointNeeded ? (
                        <p className="text-[12.5px]/4 text-(--ds-text-faint)">
                            {trans('Sends to')} <span className="font-ui-mono">{form.endpoint}</span> ·{' '}
                            <button
                                type="button"
                                className="cursor-pointer rounded-sm text-(--ds-text-muted) hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                onClick={() => setShowEndpoint(true)}
                            >
                                {trans('Change endpoint')}
                            </button>
                        </p>
                    ) : null}
                    <InputError message={errors.region} />
                </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="dest-bucket" className={labelClass}>
                        {trans('Bucket')}
                    </label>
                    <Input
                        id="dest-bucket"
                        value={form.bucket}
                        onChange={(event) => update({ bucket: event.target.value })}
                        placeholder={trans('my-backups')}
                        autoComplete="off"
                        spellCheck={false}
                        className="font-ui-mono text-[13px]"
                        required
                    />
                    <InputError message={errors.bucket} />
                </div>
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="dest-prefix" className={labelClass}>
                        {trans('Folder')} <span className="text-(--ds-text-faint)">{trans('optional')}</span>
                    </label>
                    <Input
                        id="dest-prefix"
                        value={form.prefix}
                        onChange={(event) => update({ prefix: event.target.value })}
                        placeholder={trans('serveros')}
                        autoComplete="off"
                        spellCheck={false}
                        className="font-ui-mono text-[13px]"
                    />
                    <InputError message={errors.prefix} />
                </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="dest-access" className={labelClass}>
                        {trans('Access key')}
                    </label>
                    <Input
                        id="dest-access"
                        value={form.access_key}
                        onChange={(event) => update({ access_key: event.target.value })}
                        autoComplete="off"
                        spellCheck={false}
                        className="font-ui-mono text-[13px]"
                        required
                    />
                    <InputError message={errors.access_key} />
                </div>
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="dest-secret" className={labelClass}>
                        {trans('Secret key')}
                    </label>
                    <Input
                        id="dest-secret"
                        value={form.secret_key}
                        onChange={(event) => update({ secret_key: event.target.value })}
                        type="password"
                        autoComplete="new-password"
                        placeholder={editing ? trans('Unchanged') : ''}
                        required={!editing}
                        className="font-ui-mono text-[13px]"
                    />
                    <InputError message={errors.secret_key} />
                </div>
            </div>

            {endpointNeeded ? (
                <label className="flex cursor-pointer items-center gap-2 text-[13px]/5 text-(--ds-text-secondary)">
                    <input type="checkbox" checked={form.path_style} onChange={(event) => update({ path_style: event.target.checked })} className="size-3.5 accent-(--ds-text)" />
                    {trans('Path-style URLs')}
                    <span className="text-(--ds-text-faint)">{trans('most stores other than AWS want this')}</span>
                </label>
            ) : null}

            <p className="text-[12.5px]/4.5 text-(--ds-text-faint)">{trans('Use keys that can only write to this bucket. Saving uploads a small test file to check they work.')}</p>
        </div>
    );

    const machineFields = !editing ? (
        <div key="machine" className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
                <label htmlFor="dest-machine" className={labelClass}>
                    {trans('Machine')}
                </label>
                {machines.length ? (
                    <PickerMenu
                        id="dest-machine"
                        value={form.machine_id}
                        onValueChange={(value) => update({ machine_id: value })}
                        options={machineOptions}
                        placeholder={machines.some((m) => m.online) ? trans('Pick a machine') : trans('No machines online')}
                    />
                ) : null}
                <InputError message={errors.machine_id} />
            </div>
            <p className="text-[12.5px]/4.5 text-(--ds-text-faint)">
                {trans('ServerOS adds a')} <code className="font-ui-mono text-(--ds-text-muted)">serveros-backups</code>{' '}
                {trans('user to it that can only receive files over SFTP, into')} <code className="font-ui-mono text-(--ds-text-muted)">/var/lib/serveros-backups</code>
                {trans('. Other machines send to it over SSH, so port 22 needs to be open to them.')}
            </p>
        </div>
    ) : null;

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="workspace-panel ds-modal max-h-[90vh] gap-0 overflow-y-auto p-0 font-ui text-foreground sm:max-w-lg">
                <form
                    className="flex flex-col"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    <div className="flex flex-col gap-1 px-5 pt-5">
                        <DialogTitle className="text-base/6 font-semibold">{editing ? trans('Edit :name', { name: String(editing.name) }) : trans('Add a destination')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                            {trans("Somewhere off the machine, so a dead disk or a bad deploy doesn't take your backups with it.")}
                        </DialogDescription>
                    </div>

                    <div className="flex flex-col gap-4 p-5">
                        {!editing ? (
                            <div className="ds-segments w-full!" role="radiogroup" aria-label={trans('Kind of destination')}>
                                {kinds.map((option) => {
                                    const KindIcon = option.icon;

                                    return (
                                        <button
                                            key={option.value}
                                            type="button"
                                            role="radio"
                                            aria-checked={type === option.value}
                                            aria-pressed={type === option.value}
                                            className="flex-1 cursor-pointer justify-center gap-2"
                                            onClick={() => setType(option.value)}
                                        >
                                            <KindIcon className="size-3.5 opacity-70" strokeWidth={1.75} />
                                            {option.label}
                                        </button>
                                    );
                                })}
                            </div>
                        ) : null}

                        <MorphHeight>
                            <Transition name="morph" mode="out-in">
                                {type === 's3' ? s3Fields : machineFields}
                            </Transition>
                        </MorphHeight>

                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="dest-name" className={labelClass}>
                                {trans('Name')}
                            </label>
                            <Input id="dest-name" value={form.name} onChange={(event) => update({ name: event.target.value })} maxLength={60} placeholder={placeholderName} autoComplete="off" />
                            <InputError message={errors.name} />
                        </div>

                        {errors.probe ? (
                            <p role="alert" className="rounded-[10px] bg-(--ds-red)/8 px-3 py-2.5 text-[13px]/5 text-(--ds-red) ring-1 ring-(--ds-red)/20">
                                {errors.probe}
                            </p>
                        ) : null}
                    </div>

                    <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                        <AppButton size="sm" variant="quiet" onClick={() => setOpen(false)}>
                            {' ' + trans('Cancel') + ' '}
                        </AppButton>
                        <SubmitButton
                            label={editing ? trans('Save') : type === 's3' ? trans('Check and add') : trans('Set it up')}
                            busyLabel={type === 's3' ? trans('Checking…') : trans('Setting up…')}
                            processing={processing}
                            disabled={type === 'machine' && !editing && !form.machine_id}
                        />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
