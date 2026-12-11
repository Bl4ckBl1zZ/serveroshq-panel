/** resources/js/pages/workspace/settings/MachinePolicies.vue */
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import PolicySends from '@/ui/components/machines/PolicySends';
import PolicySwitches from '@/ui/components/machines/PolicySwitches';
import TagChip from '@/ui/components/tags/TagChip';
import type { Tag } from '@/ui/components/tags/tags';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import TickBox from '@/ui/components/workspace/TickBox';
import Tile from '@/ui/components/workspace/Tile';
import { trans } from '@/ui/lib/i18n';
import { Head, router } from '@/ui/lib/inertia';
import { fieldLabel, policyBaseline, policySettings, policySummary } from '@/ui/lib/machinePolicies';
import type { MachinePolicy, PolicyRule, PolicySettings } from '@/ui/lib/machinePolicies';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import settingsRoutes from '@/ui/routes/workspace/settings';
import machinePoliciesRoutes from '@/ui/routes/workspace/settings/machine-policies';
import type { Workspace } from '@/ui/types';

type Row = MachinePolicy & {
    machines: number;
    pending: number;
    updatable: number;
    outdated: string[];
};

type Props = {
    workspace: Workspace;
    canManage: boolean;
    defaultPolicyId: number;
    policies: Row[];
    metadata: {
        providers: string[];
        regions: string[];
        tiers: string[];
    };
    tags: Tag[];
    releases: string[];
    since: string;
};

const th = 'px-3 py-2.5 text-left text-[12px]/4 font-medium';
const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';

export default function MachinePolicies({ workspace, canManage, defaultPolicyId, policies, metadata, tags, releases, since }: Props) {
    const base = onWorkspace(settingsRoutes.machinePolicies(workspace.slug)).url;

    const [open, setOpen] = useState(false);
    const [editing, setEditing] = useState<Row | null>(null);
    const [name, setName] = useState('');
    const [settings, setSettings] = useState<PolicySettings>({ ...policyBaseline });
    const [clearLogs, setClearLogs] = useState(false);
    const [saving, setSaving] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [rules, setRules] = useState<PolicyRule[]>([]);
    const [protectedServices, setProtectedServices] = useState('');
    const [confirmDelete, setConfirmDelete] = useState(false);

    const logsGoingOff = editing !== null && editing.logs && !settings.logs;
    const maskingGoingOn = editing !== null && settings.logs && editing.log_ip_masking === 'off' && settings.log_ip_masking !== 'off';
    const offerClear = (editing?.machines ?? 0) > 0 && (logsGoingOff || maskingGoingOn);

    function newPolicy(): void {
        setEditing(null);
        setName('');
        const start = policies.find((p) => p.id === defaultPolicyId);
        setSettings(start ? policySettings(start) : { ...policyBaseline });
        setRules([]);
        setProtectedServices('');
        setClearLogs(false);
        setConfirmDelete(false);
        setErrors({});
        setOpen(true);
    }

    function edit(policy: Row): void {
        setEditing(policy);
        setName(policy.name);
        setSettings(policySettings(policy));
        setRules((policy.appliesTo ?? []).map((rule) => ({ ...rule })));
        setProtectedServices((policy.protectedServices ?? []).join(', '));
        setClearLogs(false);
        setConfirmDelete(false);
        setErrors({});
        setOpen(true);
    }

    const requestOptions = {
        preserveScroll: true,
        preserveState: true,
        onStart: () => setSaving(true),
        onFinish: () => setSaving(false),
        onError: (bag: Record<string, string>) => setErrors(bag),
        onSuccess: () => setOpen(false),
    };

    function save(e: FormEvent): void {
        e.preventDefault();
        const payload = {
            name: name.trim(),
            ...settings,
            applies_to: rules.filter((rule) => rule.value.trim() !== ''),
            clear_logs: offerClear && clearLogs,
            protected_services: protectedServices
                .split(/[\s,]+/)
                .map((unit) => unit.trim())
                .filter(Boolean),
        };
        if (editing) {
            router.put(`${base}/${editing.id}`, payload, requestOptions);
        } else {
            router.post(base, payload, requestOptions);
        }
    }

    const ruleFieldOptions = ['provider', 'region', 'tier', 'tag'].map((field) => ({ value: field, label: fieldLabel(field) }));
    const tagOptions = tags.map((tag) => ({ value: String(tag.id), label: tag.name }));

    function valuesFor(field: string): string[] {
        if (field === 'provider') return metadata.providers;
        if (field === 'region') return metadata.regions;
        if (field === 'tier') return metadata.tiers;

        return [];
    }

    function tagFor(value: string): Tag | undefined {
        return tags.find((tag) => String(tag.id) === value || tag.name === value);
    }

    function updateRule(index: number, next: PolicyRule): void {
        setRules((current) => current.map((rule, i) => (i === index ? next : rule)));
    }

    function setField(index: number, rule: PolicyRule, field: string): void {
        if (rule.field === field) return;
        updateRule(index, { field, value: '' });
    }

    function addRule(): void {
        setRules([...rules, tags.length ? { field: 'tag', value: '' } : { field: 'tier', value: '' }]);
    }

    function removeRule(index: number): void {
        setRules((current) => current.filter((_, i) => i !== index));
    }

    function detailRules(policy: Row): PolicyRule[] {
        return (policy.appliesTo ?? []).filter((rule) => rule.field !== 'tag');
    }

    function tagRules(policy: Row): Tag[] {
        return (policy.appliesTo ?? [])
            .filter((rule) => rule.field === 'tag')
            .map((rule) => tagFor(rule.value))
            .filter((tag): tag is Tag => tag !== undefined);
    }

    function rulesText(policy: Row): string {
        return detailRules(policy)
            .map((rule) => `${fieldLabel(rule.field)}: ${rule.value}`)
            .join(', ');
    }

    const ordered = policies.filter((policy) => !policy.isDefault);
    const [reordering, setReordering] = useState(false);

    function move(policy: Row, by: -1 | 1): void {
        const ids = ordered.map((p) => p.id);
        const from = ids.indexOf(policy.id);
        const to = from + by;
        if (from < 0 || to < 0 || to >= ids.length) return;
        [ids[from], ids[to]] = [ids[to], ids[from]];
        router.post(
            onWorkspace(machinePoliciesRoutes.reorder(workspace.slug)).url,
            { policies: ids },
            {
                preserveScroll: true,
                preserveState: true,
                onStart: () => setReordering(true),
                onFinish: () => setReordering(false),
                onError: (bag) => setErrors(bag),
            },
        );
    }

    function installUpdates(policy: Row): void {
        router.post(`${base}/${policy.id}/install-updates`, {}, { preserveScroll: true, onError: (bag) => setErrors(bag) });
    }

    function makeDefault(policy: Row): void {
        router.post(`${base}/${policy.id}/default`, {}, requestOptions);
    }

    function remove(policy: Row): void {
        router.delete(`${base}/${policy.id}`, requestOptions);
    }

    const outdated = [...new Set(policies.flatMap((policy) => policy.outdated))];

    function followers(policy: Row): string {
        if (policy.machines === 0) return trans('No machines');

        return policy.machines === 1 ? trans('1 machine') : trans(':count machines', { count: String(policy.machines) });
    }

    const appliesError = Object.entries(errors).find(([key]) => key.startsWith('applies_to'))?.[1];
    const protectedError = errors.protected_services ?? Object.entries(errors).find(([key]) => key.startsWith('protected_services.'))?.[1];

    return (
        <>
            <Head title={trans('Machine policies')} />

            <div className="flex flex-col">
                <Tile
                    title={trans('Machine policies')}
                    description={trans(
                        'Choose what your machines look for, collect and send. A machine follows its own policy, else the first policy whose rules match it, else the default.',
                    )}
                    icon="machines-fill"
                    padded={false}
                    actions={
                        canManage ? (
                            <AppButton size="sm" onClick={newPolicy}>
                                <Plus className="size-3.5" strokeWidth={2} />
                                {trans('New policy')}
                            </AppButton>
                        ) : undefined
                    }
                >
                    <div className="overflow-x-auto">
                        <table className="w-full text-[13px]/5 sm:min-w-[640px]">
                            <thead>
                                <tr className="text-(--ds-text-muted)">
                                    <th className={cn(th, 'pl-5')}>{trans('Name')}</th>
                                    <th className={th}>{trans('What it does')}</th>
                                    <th className={cn(th, 'max-sm:hidden')}>{trans('Followed by')}</th>
                                    <th className={cn(th, 'pr-5')} />
                                </tr>
                            </thead>
                            <tbody>
                                {policies.map((policy) => (
                                    <tr key={policy.id} className="border-t border-(--ds-divider) align-top">
                                        <td className="px-3 py-3 pl-5">
                                            <span className="flex items-center gap-2">
                                                <span className="font-medium">{policy.name}</span>
                                                {policy.isDefault ? (
                                                    <span className="rounded-full bg-(--ds-blue-bg) px-1.75 py-px text-[11px]/4 font-medium text-(--ds-blue) ring-1 ring-(--ds-blue-border)">
                                                        {trans('Default')}
                                                    </span>
                                                ) : null}
                                            </span>
                                        </td>
                                        <td className="px-3 py-3 text-(--ds-text-secondary)">
                                            <span className="flex flex-col">
                                                <span>{policySummary(policy)}</span>
                                                {policy.appliesTo?.length ? (
                                                    <span className="flex flex-wrap items-center gap-1 text-[12px]/4 text-(--ds-text-muted)">
                                                        <span>{trans('Applies to')}</span>
                                                        {detailRules(policy).length ? <span>{rulesText(policy)}</span> : null}
                                                        {tagRules(policy).map((tag) => (
                                                            <TagChip key={tag.id} name={tag.name} color={tag.color} size="sm" />
                                                        ))}
                                                    </span>
                                                ) : null}
                                            </span>
                                        </td>
                                        <td className="px-3 py-3 text-(--ds-text-secondary) max-sm:hidden">
                                            <span className="flex flex-col">
                                                <span>{followers(policy)}</span>
                                                {policy.pending ? (
                                                    <span className="text-[12px]/4 text-(--ds-amber)">
                                                        {trans(':count offline, sent when they reconnect', { count: String(policy.pending) })}
                                                    </span>
                                                ) : null}
                                            </span>
                                        </td>
                                        <td className="px-3 py-2.5 pr-5 text-right">
                                            <span className="inline-flex items-center gap-2">
                                                {canManage && policy.updatable ? (
                                                    <AppButton size="sm" onClick={() => installUpdates(policy)}>
                                                        {policy.updatable === 1 ? trans('Update 1 machine') : trans('Update :count machines', { count: String(policy.updatable) })}
                                                    </AppButton>
                                                ) : null}
                                                {canManage && !policy.isDefault && ordered.length > 1 ? (
                                                    <>
                                                        <AppButton
                                                            size="sm"
                                                            variant="quiet"
                                                            aria-label={trans('Move up')}
                                                            title={trans('Move up')}
                                                            disabled={reordering || ordered[0]?.id === policy.id}
                                                            onClick={() => move(policy, -1)}
                                                        >
                                                            <ArrowUp className="size-3.5" />
                                                        </AppButton>
                                                        <AppButton
                                                            size="sm"
                                                            variant="quiet"
                                                            aria-label={trans('Move down')}
                                                            title={trans('Move down')}
                                                            disabled={reordering || ordered[ordered.length - 1]?.id === policy.id}
                                                            onClick={() => move(policy, 1)}
                                                        >
                                                            <ArrowDown className="size-3.5" />
                                                        </AppButton>
                                                    </>
                                                ) : null}
                                                {canManage ? (
                                                    <AppButton size="sm" onClick={() => edit(policy)}>
                                                        {trans('Edit')}
                                                    </AppButton>
                                                ) : null}
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <p className="border-t border-(--ds-divider) px-5 py-3 text-[12.5px]/4.5 text-(--ds-text-muted)">
                        {trans('When a machine matches more than one policy, it follows the first.')}{' '}
                        {trans(
                            'Health (CPU, memory, disk and network) is always sent: it’s how ServerOS knows a machine is up. Give a machine its own policy in its settings, or give a policy rules to match its tags.',
                        )}
                    </p>
                </Tile>

                {!open ? <InputError message={errors.update} /> : null}

                {outdated.length ? (
                    <p className="rounded-[10px] border border-(--ds-amber-border) bg-(--ds-amber-bg) px-3.5 py-3 text-[13px]/5 text-(--ds-amber-strong)">
                        {trans(
                            ':names run a daemon older than :version, so they can’t turn discovery or logs off at the source, or wait for update approval, yet. They update themselves. Logs a policy turns off are still dropped as they arrive.',
                            { names: outdated.join(', '), version: since },
                        )}
                    </p>
                ) : null}
            </div>

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-4xl">
                    <form className="flex min-w-0 flex-col" onSubmit={save}>
                        <div className="flex flex-col gap-1 px-5 pt-5">
                            <DialogTitle className="text-base/6 font-semibold">{editing ? trans('Edit policy') : trans('New policy')}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                {editing && editing.machines > 0
                                    ? trans('Saving sends it to the :count machines that follow it. Offline ones get it when they reconnect.', { count: String(editing.machines) })
                                    : trans('Give it to machines in their settings, match them by tag below, or pick it when you connect one.')}
                            </DialogDescription>
                        </div>

                        <div className="grid max-h-[70svh] gap-5 overflow-y-auto p-5 lg:grid-cols-[minmax(0,1fr)_300px]">
                            <div className="flex min-w-0 flex-col gap-4">
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="policy-name" className={labelClass}>
                                        {trans('Name')}
                                    </label>
                                    <Input
                                        id="policy-name"
                                        value={name}
                                        onChange={(e) => setName(e.target.value)}
                                        maxLength={60}
                                        placeholder={trans('Customer servers')}
                                        autoComplete="off"
                                        required
                                    />
                                    <InputError message={errors.name} />
                                </div>

                                <PolicySwitches value={settings} onValueChange={setSettings} releases={releases} />
                                <InputError message={errors.pinned_version} />

                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="policy-protected" className={labelClass}>
                                        {trans('Protected services')}
                                    </label>
                                    <Input
                                        id="policy-protected"
                                        value={protectedServices}
                                        onChange={(e) => setProtectedServices(e.target.value)}
                                        placeholder="postgresql.service, docker.service"
                                        autoComplete="off"
                                        className="font-ui-mono"
                                    />
                                    <span className="text-[13px]/4.5 text-(--ds-text-muted)">
                                        {trans('Scheduled installs and rollouts leave out updates that may restart these. People can still install them by hand.')}
                                    </span>
                                    <InputError message={protectedError} />
                                </div>

                                {!editing?.isDefault ? (
                                    <div className="flex flex-col gap-2 rounded-[10px] border border-(--ds-border) px-3.5 py-3">
                                        <div className="flex flex-col">
                                            <span className="text-[14px]/5 font-medium">{trans('Applies to')}</span>
                                            <span className="text-[13px]/4.5 text-(--ds-text-muted)">
                                                {trans('Machines with any of these details follow it, unless they picked a policy themselves.')}
                                            </span>
                                        </div>
                                        {rules.map((rule, index) => {
                                            const tag = tagFor(rule.value);
                                            return (
                                                <div key={index} className="flex items-center gap-2">
                                                    <SelectMenu<string>
                                                        value={rule.field}
                                                        options={ruleFieldOptions}
                                                        className="ds-raised-button h-8 w-36 shrink-0 text-[13px]"
                                                        aria-label={trans('Detail')}
                                                        onValueChange={(v) => setField(index, rule, String(v))}
                                                    />
                                                    <span className="text-[13px] text-(--ds-text-muted)">{rule.field === 'tag' ? trans('has') : trans('is')}</span>
                                                    {rule.field === 'tag' ? (
                                                        <>
                                                            <SelectMenu<string>
                                                                value={rule.value}
                                                                onValueChange={(v) => updateRule(index, { ...rule, value: v })}
                                                                options={tagOptions}
                                                                placeholder={tags.length ? trans('Pick a tag') : trans('No tags yet')}
                                                                disabled={!tags.length}
                                                                className="ds-raised-button h-8 min-w-0 grow text-[13px]"
                                                                aria-label={trans('Tag')}
                                                            />
                                                            {tag ? <TagChip name={tag.name} color={tag.color} size="sm" className="max-sm:hidden" /> : null}
                                                        </>
                                                    ) : (
                                                        <Input
                                                            value={rule.value}
                                                            onChange={(e) => updateRule(index, { ...rule, value: e.target.value })}
                                                            className="h-8 grow"
                                                            list={`policy-rule-values-${index}`}
                                                            placeholder={trans('performance')}
                                                            aria-label={trans('Value')}
                                                        />
                                                    )}
                                                    {rule.field !== 'tag' ? (
                                                        <datalist id={`policy-rule-values-${index}`}>
                                                            {valuesFor(rule.field).map((value) => (
                                                                <option key={value} value={value} />
                                                            ))}
                                                        </datalist>
                                                    ) : null}
                                                    <AppButton size="sm" variant="quiet" aria-label={trans('Remove')} onClick={() => removeRule(index)}>
                                                        <X className="size-3.5" />
                                                    </AppButton>
                                                </div>
                                            );
                                        })}
                                        <div>
                                            <AppButton size="sm" onClick={addRule}>
                                                <Plus className="size-3.5" strokeWidth={2} />
                                                {trans('Add a rule')}
                                            </AppButton>
                                        </div>
                                        <InputError message={appliesError} />
                                    </div>
                                ) : null}

                                {offerClear ? (
                                    <label className="flex cursor-pointer items-start gap-2.5 rounded-[10px] border border-(--ds-border) bg-(--ds-subtle) px-3.5 py-3">
                                        <TickBox value={clearLogs} onValueChange={setClearLogs} className="mt-0.5" />
                                        <span className="flex flex-col">
                                            <span className="text-[13.5px]/5 font-medium">
                                                {maskingGoingOn ? trans('Also delete the logs they sent with full IP addresses') : trans('Also delete the logs they already sent')}
                                            </span>
                                            <span className="text-[12.5px]/4.5 text-(--ds-text-muted)">
                                                {trans('From the :count machines that follow this policy. This can’t be undone.', { count: String(editing?.machines ?? 0) })}
                                            </span>
                                        </span>
                                    </label>
                                ) : null}
                                <InputError message={errors.policy} />
                            </div>

                            <div className="flex flex-col gap-2">
                                <span className={labelClass}>{trans('What its servers send')}</span>
                                <PolicySends settings={settings} />
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 border-t border-(--ds-border) px-4 py-3">
                            {editing && !editing.isDefault && confirmDelete ? (
                                <>
                                    <span className="text-[13px]/5 text-(--ds-text-secondary)">
                                        {editing.machines === 0
                                            ? trans('Delete this policy?')
                                            : editing.machines === 1
                                              ? trans('Delete this policy? 1 machine follows it and will switch to another policy.')
                                              : trans('Delete this policy? :count machines follow it and will switch to another policy.', { count: String(editing.machines) })}
                                    </span>
                                    <AppButton size="sm" variant="quiet" disabled={saving} onClick={() => setConfirmDelete(false)}>
                                        {trans('Keep it')}
                                    </AppButton>
                                    <AppButton size="sm" variant="quiet" className="text-(--ds-red)" disabled={saving} onClick={() => remove(editing)}>
                                        {trans('Delete policy')}
                                    </AppButton>
                                </>
                            ) : editing && !editing.isDefault ? (
                                <>
                                    <AppButton size="sm" variant="quiet" className="text-(--ds-red)" disabled={saving} onClick={() => setConfirmDelete(true)}>
                                        {trans('Delete')}
                                    </AppButton>
                                    <AppButton size="sm" variant="quiet" disabled={saving} onClick={() => makeDefault(editing)}>
                                        {trans('Make default')}
                                    </AppButton>
                                </>
                            ) : null}
                            <span className="grow" />
                            <AppButton size="sm" variant="quiet" onClick={() => setOpen(false)}>
                                {trans('Cancel')}
                            </AppButton>
                            <SubmitButton label={editing ? trans('Save') : trans('Create policy')} busyLabel={trans('Saving…')} processing={saving} disabled={name.trim() === ''} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
