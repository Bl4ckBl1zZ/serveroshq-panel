/** resources/js/components/integrations/CreateServerDialog.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import FilterPills from '@/ui/components/dash/FilterPills';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import IntegrationLogo from '@/ui/components/integrations/IntegrationLogo';
import type { Operation, ServerPlans, ServerSize } from '@/ui/components/integrations/integrations';
import { money, sendJson } from '@/ui/components/integrations/integrations';
import OperationSteps from '@/ui/components/integrations/OperationSteps';
import ServerTypeList from '@/ui/components/integrations/ServerTypeList';
import SizeFields from '@/ui/components/integrations/SizeFields';
import { operationActive, useOperation } from '@/ui/components/integrations/useOperation';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import { options as serverOptions, store as storeServer } from '@/ui/routes/workspace/integrations/servers';
import type { Workspace } from '@/ui/types';

type Family = 'shared' | 'arm' | 'dedicated';

type Props = {
    integration: { id: number; label: string; providerName: string; logo: string };
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onMade?: (operation: Operation) => void;
};

const familyOf = (t: { cpu: string; architecture: string }): Family => (t.cpu === 'dedicated' ? 'dedicated' : t.architecture === 'arm' ? 'arm' : 'shared');

const fieldClass =
    'h-8 w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';
const labelClass = 'text-[12.5px]/4 text-fg-tertiary';

export default function CreateServerDialog({ integration, open = false, onOpenChange, onMade }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const slug = page.props.workspace.slug;

    const [plans, setPlans] = useState<ServerPlans | null>(null);
    const custom = plans?.rules?.sizing === 'custom';
    const [size, setSize] = useState<ServerSize>({ cores: 2, memoryGb: 2, diskGb: 20 });
    const [user, setUser] = useState('');
    const [sshKeys, setSshKeys] = useState('');
    const [network, setNetwork] = useState<'dhcp' | 'static'>('dhcp');
    const [address, setAddress] = useState('');
    const [gateway, setGateway] = useState('');
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [saving, setSaving] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [name, setName] = useState('');
    const [location, setLocation] = useState<string | null>(null);
    const [type, setType] = useState<string | null>(null);
    const [image, setImage] = useState<string | null>(null);
    const [keys, setKeys] = useState<Record<string, boolean>>({});
    const [family, setFamily] = useState<Family>('shared');

    const { operation, setOperation, follow } = useOperation(
        () => slug,
        null,
        (done) => {
            if (done.state === 'done') {
                router.reload({ only: ['servers', 'operations', 'usage'] });
            }
        },
    );

    const typesHere = (plans?.types ?? []).filter((t) => location !== null && (t.locations ?? []).includes(location));
    const families = (
        [
            { value: 'shared', label: trans('Shared') },
            { value: 'arm', label: trans('Arm') },
            { value: 'dedicated', label: trans('Dedicated') },
        ] as const
    )
        .map((option) => ({ ...option, count: typesHere.filter((t) => familyOf(t) === option.value).length }))
        .filter((option) => option.count > 0);
    const shownTypes = typesHere.filter((t) => familyOf(t) === family);
    const chosenType = plans?.types.find((t) => t.name === type) ?? null;
    const images = custom ? (plans?.images ?? []) : (plans?.images ?? []).filter((i) => i.architecture === (chosenType?.architecture ?? 'x86'));
    const imageOptions = images.map((i) => {
        const label = custom && i.location ? `${i.label} · ${i.location}` : i.label;

        return { value: i.id, label: i.recommended ? trans(':name (recommended)', { name: label }) : label };
    });
    const template = images.find((i) => i.id === image) ?? null;
    const templateNote = !custom || !template
        ? null
        : !template.agent
          ? trans('It has no QEMU guest agent, so once it’s up you’ll get one command to run on it as root.')
          : !template.cloudInit
            ? trans('It has no cloud-init drive, so the user, keys and network below aren’t applied.')
            : trans('It has the QEMU guest agent and a cloud-init drive, so it installs ServerOS on its own.');
    const amount = chosenType && location && plans ? chosenType.prices?.[location]?.monthly : undefined;
    const price = amount === undefined || !plans ? null : money(amount, plans.currency);

    useWatch(location, () => {
        let nextFamily = family;
        if (!families.some((f) => f.value === family)) {
            nextFamily = families[0]?.value ?? 'shared';
            setFamily(nextFamily);
        }
        const nextShown = typesHere.filter((t) => familyOf(t) === nextFamily);
        if (!nextShown.some((t) => t.name === type)) {
            setType(nextShown[0]?.name ?? null);
        }
    });
    useWatch(family, () => {
        if (!shownTypes.some((t) => t.name === type)) {
            setType(shownTypes[0]?.name ?? null);
        }
    });
    useWatch(template, (picked) => {
        if (custom && picked?.size) {
            setSize({ ...picked.size });
        }
    });
    useWatch(chosenType, () => {
        if (!images.some((i) => i.id === image)) {
            setImage(images.find((i) => i.recommended)?.id ?? images[0]?.id ?? null);
        }
    });

    async function load(): Promise<void> {
        setLoading(true);
        setLoadError('');
        const result = await sendJson<ServerPlans>('GET', onWorkspace(serverOptions({ workspace: slug, integration: integration.id })).url);
        setLoading(false);
        if (!result.ok) {
            setLoadError(result.message || trans('The options couldn’t be loaded. Try again.'));

            return;
        }
        const loaded = result.data;
        setPlans(loaded);
        setKeys(Object.fromEntries(loaded.keys.map((k) => [k.id, true])));
        setLocation(loaded.locations[0]?.name ?? null);
        if (loaded.rules?.sizing === 'custom') {
            setImage(loaded.images.find((i) => i.recommended)?.id ?? loaded.images[0]?.id ?? null);
        }
    }

    useWatch(open, (shown) => {
        if (!shown) return;
        setErrors({});
        if (!operationActive(operation)) {
            setOperation(null);
            setName('');
        }
        if (!plans) void load();
    });

    async function submit(): Promise<void> {
        if (!image || (!custom && (!type || !location))) {
            return;
        }
        setSaving(true);
        setErrors({});
        const result = await sendJson<{ operation: Operation }>(
            'POST',
            onWorkspace(storeServer({ workspace: slug, integration: integration.id })).url,
            custom
                ? {
                      name: name.trim(),
                      image,
                      cores: size.cores,
                      memory_gb: size.memoryGb,
                      disk_gb: size.diskGb,
                      user: user.trim() || null,
                      ssh_keys: sshKeys.trim() || null,
                      address: network === 'static' ? address.trim() : null,
                      gateway: network === 'static' ? gateway.trim() : null,
                  }
                : {
                      name: name.trim(),
                      location,
                      type,
                      image,
                      keys: Object.entries(keys)
                          .filter(([, on]) => on)
                          .map(([id]) => id),
                  },
        );
        setSaving(false);
        if (!result.ok) {
            setErrors({
                ...result.errors,
                form: result.errors.form ?? (Object.keys(result.errors).length ? '' : result.message || trans('That didn’t work. Try again.')),
            });

            return;
        }
        follow(result.data.operation);
        onMade?.(result.data.operation);
    }

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent
                className="workspace-panel ds-modal flex max-h-[calc(100svh-2rem)] flex-col gap-0 overflow-hidden !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[560px]"
                showCloseButton={false}
            >
                <div className="flex items-start gap-3 pt-[18px] pr-4 pb-4 pl-5">
                    <IntegrationLogo logo={integration.logo} />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">
                            {operation ? operation.name : trans('New server in :name', { name: integration.label })}
                        </DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {operation
                                ? trans('You can close this. It keeps going, and shows on the account page.')
                                : custom
                                  ? trans(
                                        ':provider can’t take a startup script, so ServerOS installs itself through the QEMU guest agent once the VM is up, and it joins :workspace. Without the agent, you get one command to run.',
                                        { provider: integration.providerName, workspace: page.props.workspace.name },
                                    )
                                  : trans('It installs ServerOS as it starts, and joins :workspace on its own.', { workspace: page.props.workspace.name })}
                        </DialogDescription>
                    </div>
                    <kbd className="flex h-5 items-center rounded-[5px] border-[0.5px] border-edge-strong px-1.5 font-ui text-[11px]/[14px] text-fg-muted">Esc</kbd>
                </div>

                {operation ? (
                    <div className="flex flex-col gap-4 px-5 pb-5">
                        <OperationSteps operation={operation} />
                        <div className="flex justify-end gap-2">
                            <DashButton label={trans('Close')} onClick={() => onOpenChange?.(false)} />
                            {operation.state === 'done' && operation.machineId ? (
                                <DashButton
                                    variant="primary"
                                    href={onWorkspace(machinesRoutes.show({ workspace: slug, machine: operation.machineId })).url}
                                    label={trans('Open :name', { name: operation.name })}
                                />
                            ) : null}
                        </div>
                    </div>
                ) : (
                    <form
                        className="flex min-h-0 flex-1 flex-col"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void submit();
                        }}
                    >
                        {loading ? (
                            <div className="px-5 pb-6 text-[13px]/5 text-fg-muted" role="status">
                                {trans('Asking :name what it has…', { name: integration.providerName })}
                            </div>
                        ) : loadError ? (
                            <div className="flex flex-col items-start gap-3 px-5 pb-5">
                                <p className="text-[13px]/5 text-status-down" role="alert">
                                    {loadError}
                                </p>
                                <DashButton size="sm" label={trans('Try again')} onClick={() => void load()} />
                            </div>
                        ) : plans ? (
                            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-[18px]">
                                <label className="flex flex-col gap-1.5">
                                    <span className={labelClass}>{trans('Name')}</span>
                                    <input
                                        value={name}
                                        onChange={(e) => setName(e.target.value)}
                                        type="text"
                                        maxLength={63}
                                        required
                                        autoFocus
                                        autoComplete="off"
                                        spellCheck="false"
                                        placeholder={trans('web-3')}
                                        className={fieldClass}
                                    />
                                    {errors.name ? (
                                        <span className="text-[12px]/4 text-status-down" role="alert">
                                            {errors.name}
                                        </span>
                                    ) : null}
                                </label>

                                {custom ? (
                                    <>
                                        <label className="flex flex-col gap-1.5">
                                            <span className={labelClass}>{trans('Template')}</span>
                                            {imageOptions.length ? (
                                                <SelectMenu
                                                    value={image}
                                                    onValueChange={(value: string) => setImage(value)}
                                                    options={imageOptions}
                                                    aria-label={trans('Template')}
                                                    className="h-8 rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field"
                                                />
                                            ) : (
                                                <span className="text-[12.5px]/[18px] text-fg-muted">
                                                    {trans(
                                                        'There are no VM templates here yet. Make one in :provider (convert a VM with cloud-init and the QEMU guest agent to a template), then try again.',
                                                        { provider: integration.providerName },
                                                    )}
                                                </span>
                                            )}
                                            {errors.image ? (
                                                <span className="text-[12px]/4 text-status-down" role="alert">
                                                    {errors.image}
                                                </span>
                                            ) : templateNote ? (
                                                <span className="text-[12px]/4 text-fg-muted">{templateNote}</span>
                                            ) : null}
                                        </label>

                                        <SizeFields value={size} onValueChange={setSize} minDiskGb={template?.size?.diskGb ?? 1} errors={errors} />

                                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                            <label className="flex flex-col gap-1.5">
                                                <span className={labelClass}>{trans('User')}</span>
                                                <input
                                                    value={user}
                                                    onChange={(e) => setUser(e.target.value)}
                                                    type="text"
                                                    maxLength={32}
                                                    autoComplete="off"
                                                    spellCheck="false"
                                                    placeholder={trans('The template’s own')}
                                                    className={fieldClass}
                                                />
                                                {errors.user ? (
                                                    <span className="text-[12px]/4 text-status-down" role="alert">
                                                        {errors.user}
                                                    </span>
                                                ) : null}
                                            </label>
                                            <div className="flex flex-col gap-1.5">
                                                <span className={labelClass}>{trans('Network')}</span>
                                                <FilterPills
                                                    value={network}
                                                    onValueChange={setNetwork}
                                                    options={[
                                                        { value: 'dhcp' as const, label: trans('DHCP') },
                                                        { value: 'static' as const, label: trans('Fixed address') },
                                                    ]}
                                                    label={trans('Network')}
                                                />
                                            </div>
                                        </div>

                                        {network === 'static' ? (
                                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                                <label className="flex flex-col gap-1.5">
                                                    <span className={labelClass}>{trans('IPv4 address')}</span>
                                                    <input
                                                        value={address}
                                                        onChange={(e) => setAddress(e.target.value)}
                                                        type="text"
                                                        required
                                                        autoComplete="off"
                                                        spellCheck="false"
                                                        placeholder="192.168.1.50/24"
                                                        className={fieldClass}
                                                    />
                                                    {errors.address ? (
                                                        <span className="text-[12px]/4 text-status-down" role="alert">
                                                            {errors.address}
                                                        </span>
                                                    ) : null}
                                                </label>
                                                <label className="flex flex-col gap-1.5">
                                                    <span className={labelClass}>{trans('Gateway')}</span>
                                                    <input
                                                        value={gateway}
                                                        onChange={(e) => setGateway(e.target.value)}
                                                        type="text"
                                                        required
                                                        autoComplete="off"
                                                        spellCheck="false"
                                                        placeholder="192.168.1.1"
                                                        className={fieldClass}
                                                    />
                                                    {errors.gateway ? (
                                                        <span className="text-[12px]/4 text-status-down" role="alert">
                                                            {errors.gateway}
                                                        </span>
                                                    ) : null}
                                                </label>
                                            </div>
                                        ) : null}

                                        <label className="flex flex-col gap-1.5">
                                            <span className={labelClass}>{trans('SSH keys')}</span>
                                            <textarea
                                                value={sshKeys}
                                                onChange={(e) => setSshKeys(e.target.value)}
                                                rows={3}
                                                spellCheck="false"
                                                placeholder={trans('ssh-ed25519 AAAA… you@laptop, one per line')}
                                                className="min-h-[72px] w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 py-1.5 font-ui-mono text-[12px]/[18px] text-fg-primary shadow-field outline-none placeholder:font-ui placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]"
                                            />
                                            {errors.ssh_keys ? (
                                                <span className="text-[12px]/4 text-status-down" role="alert">
                                                    {errors.ssh_keys}
                                                </span>
                                            ) : (
                                                <span className="text-[12px]/4 text-fg-muted">{trans('Optional. Cloud-init adds them for the user above.')}</span>
                                            )}
                                        </label>
                                    </>
                                ) : null}

                                {!custom ? (
                                    <div className="flex flex-col gap-1.5">
                                        <span className={labelClass}>{trans('Location')}</span>
                                        <div role="radiogroup" aria-label={trans('Location')} className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                                            {plans.locations.map((place) => (
                                                <button
                                                    key={place.name}
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={location === place.name}
                                                    className={cn(
                                                        'flex cursor-pointer flex-col items-start rounded-[8px] border-[0.5px] px-2.5 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                                        location === place.name ? 'border-[rgba(51,97,255,0.7)] bg-[rgba(51,97,255,0.08)]' : 'border-edge-card bg-surface-card hover:bg-surface-hover',
                                                    )}
                                                    onClick={() => setLocation(place.name)}
                                                >
                                                    <span className="text-[13px]/5 font-medium text-fg-primary">{place.city}</span>
                                                    <span className="font-ui-mono text-[11.5px]/4 text-fg-muted">
                                                        {place.name} · {place.country}
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                        {errors.location ? <span className="text-[12px]/4 text-status-down">{errors.location}</span> : null}
                                    </div>
                                ) : null}

                                {!custom ? (
                                    <div className="flex flex-col gap-1.5">
                                        <div className="flex items-center justify-between gap-3">
                                            <span className={labelClass}>{trans('Server type')}</span>
                                            {families.length > 1 ? <FilterPills value={family} onValueChange={setFamily} options={families} label={trans('Kind of server')} /> : null}
                                        </div>
                                        <ServerTypeList value={type} onValueChange={setType} types={shownTypes} currency={plans.currency} location={location} label={trans('Server type')} />
                                        {errors.type ? <span className="text-[12px]/4 text-status-down">{errors.type}</span> : null}
                                    </div>
                                ) : null}

                                {!custom ? (
                                    <label className="flex flex-col gap-1.5">
                                        <span className={labelClass}>{trans('Operating system')}</span>
                                        <SelectMenu
                                            value={image}
                                            onValueChange={(value: string) => setImage(value)}
                                            options={imageOptions}
                                            aria-label={trans('Operating system')}
                                            className="h-8 rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field"
                                        />
                                        {errors.image ? <span className="text-[12px]/4 text-status-down">{errors.image}</span> : null}
                                    </label>
                                ) : null}

                                {!custom ? (
                                    <div className="flex flex-col gap-1.5">
                                        <span className={labelClass}>{trans('SSH keys')}</span>
                                        {plans.keys.length ? (
                                            <div className="flex flex-col rounded-[10px] border-[0.5px] border-edge-card bg-surface-card">
                                                {plans.keys.map((key) => (
                                                    <label key={key.id} className="flex cursor-pointer items-center gap-2.5 border-t-[0.5px] border-edge px-3 py-2 first:border-t-0">
                                                        <DashCheckbox value={keys[key.id]} onValueChange={(on) => setKeys((current) => ({ ...current, [key.id]: on }))} label={key.name} />
                                                        <span className="flex-1 truncate text-[13px]/5">{key.name}</span>
                                                        {key.fingerprint ? <span className="font-ui-mono text-[11px]/4 text-fg-faint">{key.fingerprint.slice(-11)}</span> : null}
                                                    </label>
                                                ))}
                                            </div>
                                        ) : null}
                                        <span className="text-[12px]/4 text-fg-muted">
                                            {plans.rules?.rootPassword === false
                                                ? trans('Optional. Without one, use the ServerOS terminal.')
                                                : trans('Optional. Without one, use the ServerOS terminal, or reset the root password at :provider.', { provider: integration.providerName })}
                                        </span>
                                    </div>
                                ) : null}

                                {errors.form ? (
                                    <p
                                        className="rounded-[8px] border-[0.5px] border-[rgba(240,105,90,0.25)] bg-[rgba(240,105,90,0.07)] px-3 py-2 text-[12.5px]/[18px] text-fg-secondary"
                                        role="alert"
                                    >
                                        {errors.form}
                                    </p>
                                ) : null}
                            </div>
                        ) : null}

                        <div className="flex shrink-0 items-center gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                            <span className="flex flex-1 items-center gap-1.5 text-[12.5px]/4 text-fg-muted">
                                {price ? (
                                    <>
                                        <FilledIcon name="info-fill" size={13} />
                                        {trans(':price a month at :provider', { price, provider: integration.providerName })}
                                    </>
                                ) : null}
                            </span>
                            <DashButton label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                            <DashButton type="submit" variant="primary" label={trans('Make server')} loading={saving} disabled={!plans || !image || !name.trim() || (!custom && !type)} />
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
