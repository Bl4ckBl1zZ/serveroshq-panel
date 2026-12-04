/** resources/js/components/machines/settings/MachineDetails.vue */
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import { privateAddress } from '@/ui/components/machines/machineFormat';
import { environmentLabels } from '@/ui/components/machines/machines';
import type { Environment, Machine } from '@/ui/components/machines/machines';
import { useAutosaveForm } from '@/ui/components/machines/settings/autosave';
import FieldSelect from '@/ui/components/machines/settings/FieldSelect';
import type { FieldOption } from '@/ui/components/machines/settings/FieldSelect';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import TagPicker from '@/ui/components/tags/TagPicker';
import type { Tag } from '@/ui/components/tags/tags';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import iconRoutes from '@/ui/routes/workspace/machines/icon';

type Props = {
    machine: Machine;
    workspaceSlug: string;
    environments: string[];
    detected: {
        provider: string | null;
        region: string | null;
        tier: string | null;
    };
    providers: string[];
    tags: Tag[];
    canManage: boolean;
    onSaved?: () => void;
};

type DetailsForm = {
    name: string;
    environment: string;
    provider: string;
    region: string;
    tier: string;
    tags: string[];
};

function tagsOf(machine: Machine): string[] {
    return (machine.tags ?? []).map((tag) => tag.name);
}

const environmentDots: Record<Environment, string> = {
    production: 'bg-dash-blue',
    staging: 'bg-[#f5a833]',
    development: 'bg-fg-muted',
};

function commitOnEnter(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.currentTarget.blur();
}

export default function MachineDetails({ machine, workspaceSlug, environments, detected, providers, tags, canManage, onSaved }: Props) {
    const args = {
        workspace: workspaceSlug,
        machine: machine.id!,
    };

    const { form, dataRef, setField, dirty, markSaved, inFlightRef, queuedRef } = useAutosaveForm<DetailsForm>({
        name: machine.name,
        environment: machine.environment as string,
        provider: machine.providerManual ? machine.provider : '',
        region: machine.region ?? '',
        tier: machine.tier ?? '',
        tags: tagsOf(machine),
    });

    function save(): void {
        if (!canManage || !dirty()) return;
        if (inFlightRef.current) {
            queuedRef.current = true;

            return;
        }
        const sent = JSON.parse(JSON.stringify(dataRef.current)) as DetailsForm;
        inFlightRef.current = true;
        form.transform((formData) => ({
            ...formData,
            region: !machine.regionManual && formData.region.trim() === (detected.region ?? '') ? '' : formData.region,
        }));
        form.patch(onWorkspace(machinesRoutes.update(args)).url, {
            preserveScroll: true,
            preserveState: true,
            onSuccess: (page) => {
                // The machine as the server has it now (Vue read the updated prop).
                const fresh = (page.props as { machine?: Machine }).machine ?? machine;
                markSaved({ ...sent, tags: tagsOf(fresh) });
                if (!queuedRef.current) setField('tags', tagsOf(fresh));
                onSaved?.();
            },
            onFinish: () => {
                inFlightRef.current = false;
                if (!queuedRef.current) return;
                queuedRef.current = false;
                saveLatest.current();
            },
        });
    }

    // onFinish runs after later renders: it saves with the props of the latest one.
    const saveLatest = useRef(save);
    useEffect(() => {
        saveLatest.current = save;
    });

    const environmentOptions: FieldOption<string>[] = environments.map((value) => ({
        value,
        label: environmentLabels[value as Environment] ?? value,
    }));

    function setEnvironment(value: string): void {
        setField('environment', value);
        save();
    }

    const autoProvider = detected.provider ?? 'Other';

    const providerOptions = ((): FieldOption<string>[] => {
        const seen = new Set<string>([autoProvider.toLowerCase()]);
        const options: FieldOption<string>[] = [
            {
                value: '',
                label: autoProvider === 'Other' ? trans('Other') : autoProvider,
                hint: detected.provider ? trans('What the daemon detects') : trans('The daemon couldn’t tell'),
            },
        ];
        for (const name of [...(machine.providerManual ? [machine.provider] : []), ...providers]) {
            if (!name || seen.has(name.toLowerCase())) continue;
            seen.add(name.toLowerCase());
            options.push({ value: name, label: name });
        }
        options.push({
            value: '\u0000custom',
            label: trans('Type a name…'),
            separated: true,
        });

        return options;
    })();

    const [typingProvider, setTypingProvider] = useState(false);
    const providerInput = useRef<HTMLInputElement>(null);

    function setProvider(value: string): void {
        if (value === '\u0000custom') {
            setTypingProvider(true);
            // After the menu has closed and handed focus back (Vue: nextTick).
            setTimeout(() => providerInput.current?.focus(), 0);

            return;
        }
        setField('provider', value);
        save();
    }

    function finishProvider(): void {
        setTypingProvider(false);
        save();
    }

    const shownProvider = form.data.provider.trim() === '' ? autoProvider : form.data.provider;

    const iconInput = useRef<HTMLInputElement>(null);
    const [iconBusy, setIconBusy] = useState(false);
    const [iconError, setIconError] = useState<string | null>(null);

    function uploadIcon(event: ChangeEvent<HTMLInputElement>): void {
        const file = event.target.files?.[0];
        if (!file) return;
        router.post(
            onWorkspace(iconRoutes.update(args)).url,
            { icon: file },
            {
                forceFormData: true,
                preserveScroll: true,
                preserveState: true,
                onStart: () => {
                    setIconBusy(true);
                    setIconError(null);
                },
                onError: (bag) => setIconError(bag.icon ?? null),
                onFinish: () => {
                    setIconBusy(false);
                    if (iconInput.current) iconInput.current.value = '';
                },
            },
        );
    }

    function removeIcon(): void {
        router.delete(onWorkspace(iconRoutes.destroy(args)).url, {
            preserveScroll: true,
            preserveState: true,
            onStart: () => setIconBusy(true),
            onFinish: () => setIconBusy(false),
        });
    }

    function setTags(names: string[]): void {
        setField('tags', names);
        save();
    }

    const tagError = (Object.entries(form.errors) as [string, string | undefined][]).find(([key]) => key.startsWith('tags'))?.[1] ?? null;

    const lan = privateAddress(machine);

    return (
        <>
            <DashTray panelClass="gap-1 px-[18px] pt-3 pb-1" icon="settings-fill" title={trans('General')}>
                <SettingsRow label={trans('Name')} labelFor="machine-name" error={form.errors.name}>
                    <div className="dash-field w-[232px] max-w-full">
                        <input
                            id="machine-name"
                            value={form.data.name}
                            onChange={(event) => setField('name', event.target.value)}
                            maxLength={255}
                            required
                            spellCheck={false}
                            autoComplete="off"
                            disabled={!canManage}
                            onBlur={save}
                            onKeyDown={commitOnEnter}
                        />
                    </div>
                </SettingsRow>

                <SettingsRow label={trans('Environment')} hint={trans('Its badge, and a filter on Machines')} error={form.errors.environment}>
                    <FieldSelect
                        value={form.data.environment}
                        options={environmentOptions}
                        label={trans('Environment')}
                        disabled={!canManage}
                        onValueChange={setEnvironment}
                        lead={<span className={`size-[7px] shrink-0 rounded-full ${environmentDots[form.data.environment as Environment] ?? ''}`} aria-hidden="true" />}
                    />
                </SettingsRow>

                <SettingsRow label={trans('Icon')} error={iconError}>
                    <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-[7px] border-[0.5px] border-[#d4d4d4] bg-[#f2f2f2] shadow-card dark:border-[#383838] dark:bg-[#242424]">
                        {machine.iconUrl ? <img src={machine.iconUrl} alt="" className="size-full object-cover" /> : <BrandLogo name={machine.provider} size={15} />}
                    </span>
                    {canManage ? (
                        <>
                            <input ref={iconInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={uploadIcon} />
                            {machine.iconUrl ? <DashButton size="sm" label={trans('Remove')} disabled={iconBusy} onClick={removeIcon} /> : null}
                            <DashButton size="sm" label={trans('Change')} loading={iconBusy} onClick={() => iconInput.current?.click()} />
                        </>
                    ) : null}
                </SettingsRow>

                <SettingsRow label={trans('Tags')} error={tagError}>
                    <TagPicker value={form.data.tags} tags={tags} disabled={!canManage} className="justify-end" onValueChange={setTags} />
                    {!canManage && form.data.tags.length === 0 ? <span className="text-[13px]/5 text-fg-faint">{trans('None')}</span> : null}
                </SettingsRow>
            </DashTray>

            <DashTray panelClass="gap-1 px-[18px] pt-3 pb-1" icon="globe-fill" title={trans('Where it runs')}>
                <SettingsRow label={trans('Provider')} error={form.errors.provider}>
                    {typingProvider ? (
                        <div className="dash-field w-[232px] max-w-full">
                            <BrandLogo name={form.data.provider} size={14} />
                            <input
                                ref={providerInput}
                                value={form.data.provider}
                                onChange={(event) => setField('provider', event.target.value)}
                                maxLength={60}
                                spellCheck={false}
                                autoComplete="off"
                                placeholder={autoProvider}
                                aria-label={trans('Provider')}
                                onBlur={finishProvider}
                                onKeyDown={commitOnEnter}
                            />
                        </div>
                    ) : (
                        <FieldSelect
                            value={form.data.provider}
                            options={providerOptions}
                            display={shownProvider}
                            label={trans('Provider')}
                            disabled={!canManage}
                            onValueChange={setProvider}
                            lead={<BrandLogo name={shownProvider} size={14} />}
                        />
                    )}
                </SettingsRow>

                <SettingsRow label={trans('Region')} labelFor="machine-region" error={form.errors.region}>
                    <div className="dash-field w-[232px] max-w-full font-ui-mono text-[12px]/4">
                        <input
                            id="machine-region"
                            value={form.data.region}
                            onChange={(event) => setField('region', event.target.value)}
                            maxLength={60}
                            spellCheck={false}
                            autoComplete="off"
                            placeholder={detected.region ?? trans('None')}
                            disabled={!canManage}
                            onBlur={save}
                            onKeyDown={commitOnEnter}
                        />
                    </div>
                </SettingsRow>

                <SettingsRow label={trans('Tier')} labelFor="machine-tier" error={form.errors.tier}>
                    <div className="dash-field w-[232px] max-w-full font-ui-mono text-[12px]/4">
                        <input
                            id="machine-tier"
                            value={form.data.tier}
                            onChange={(event) => setField('tier', event.target.value)}
                            maxLength={60}
                            spellCheck={false}
                            autoComplete="off"
                            placeholder={detected.tier ?? trans('None')}
                            disabled={!canManage}
                            onBlur={save}
                            onKeyDown={commitOnEnter}
                        />
                    </div>
                </SettingsRow>

                <SettingsRow label={trans('Address')}>
                    <span className="flex flex-col items-end font-ui-mono text-[12px]/[18px] whitespace-nowrap">
                        <span className="text-fg-primary">{machine.ip || '–'}</span>
                        {lan ? <span className="text-fg-muted">{trans(':address private', { address: lan })}</span> : null}
                    </span>
                </SettingsRow>
            </DashTray>
        </>
    );
}
