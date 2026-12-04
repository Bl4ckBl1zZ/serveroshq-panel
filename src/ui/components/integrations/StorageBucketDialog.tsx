/** resources/js/components/integrations/StorageBucketDialog.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import type { BackupStorageAccount, StorageBucket } from '@/ui/components/integrations/storage';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import storageRoutes from '@/ui/routes/workspace/integrations/storage';
import type { Workspace } from '@/ui/types';

type Props = {
    account: BackupStorageAccount;
    bucket?: StorageBucket | null;
    integrationId: number;
    providerName: string;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

const labelClass = 'text-[12.5px]/4 text-fg-tertiary';
const fieldClass =
    'h-8 w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';

export default function StorageBucketDialog({ account, bucket = null, integrationId, providerName, open = false, onOpenChange }: Props) {
    const page = usePage<{ workspace: Workspace }>();

    const [keep, setKeep] = useState('');
    const [schedule, setSchedule] = useState('daily');
    const [name, setName] = useState('');
    const [choices, setChoices] = useState<Record<string, string>>({});
    const [picked, setPicked] = useState<Record<number, boolean>>({});
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [processing, setProcessing] = useState(false);

    useWatch(open, (shown) => {
        if (!shown) return;
        setErrors({});
        setName('');
        setSchedule('daily');
        setKeep(bucket?.keepDays ? String(bucket.keepDays) : '');
        setChoices(Object.fromEntries(account.options.map((option) => [option.key, option.options[0]?.value ?? ''])));
        setPicked(
            Object.fromEntries(account.machines.map((machine) => [machine.id, bucket ? bucket.machines.some((m) => m.id === machine.id) : machine.destinationId === null])),
        );
    });

    const keepOptions = [
        { value: '', label: trans('Keep every backup') },
        ...account.keepOptions.map((days) => ({ value: String(days), label: trans('Delete after :days days', { days: String(days) }) })),
    ];
    const scheduleOptions = [
        { value: 'daily', label: trans('Daily') },
        { value: 'weekly', label: trans('Weekly') },
    ];
    const chosen = account.machines.filter((machine) => picked[machine.id]);

    function elsewhere(machineId: number): string | null {
        const machine = account.machines.find((m) => m.id === machineId);
        if (!machine?.destination || machine.destinationId === bucket?.destination?.id) {
            return null;
        }

        return trans('Backs up to :destination now', { destination: machine.destination });
    }

    function submit(): void {
        const args = { workspace: page.props.workspace.slug, integration: integrationId };
        const machines = chosen.map((machine) => machine.id);
        const options = {
            preserveScroll: true,
            onStart: () => setProcessing(true),
            onFinish: () => setProcessing(false),
            onError: (bag: Record<string, string>) => setErrors(bag),
            onSuccess: () => onOpenChange?.(false),
        };

        if (bucket) {
            router.put(
                onWorkspace(storageRoutes.update({ ...args, bucket: bucket.id })).url,
                { keep_days: keep === '' ? null : Number(keep), machines, schedule },
                options,
            );

            return;
        }

        router.post(
            onWorkspace(storageRoutes.store(args)).url,
            { name: name.trim() || null, keep_days: keep === '' ? null : Number(keep), machines, schedule, ...choices },
            options,
        );
    }

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent className="workspace-panel ds-modal max-h-[calc(100svh-2rem)] gap-0 overflow-y-auto !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[480px]">
                <form
                    className="flex flex-col"
                    onSubmit={(e) => {
                        e.preventDefault();
                        submit();
                    }}
                >
                    <div className="flex flex-col gap-0.5 px-5 pt-[18px] pb-4">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em]">{bucket ? trans('Edit :bucket', { bucket: bucket.name }) : trans('Set up backups')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {bucket ? (
                                trans('Choose how long backups stay and which machines back up here.')
                            ) : (
                                <>
                                    {trans('ServerOS makes a private bucket called')} <span className="font-ui-mono text-fg-secondary">{account.suggestedName}</span>{' '}
                                    {trans('at :provider, with a key that can only reach it, and adds it as a backup destination.', { provider: providerName })}
                                </>
                            )}
                        </DialogDescription>
                    </div>

                    <div className="flex flex-col gap-4 px-5 pb-[18px]">
                        <label className="flex flex-col gap-1.5">
                            <span className={labelClass}>{trans('How long backups stay')}</span>
                            <SelectMenu value={keep} onValueChange={(value: string) => setKeep(value)} options={keepOptions} aria-label={trans('How long backups stay')} className={fieldClass} />
                            <span className="text-[12px]/4 text-fg-muted">
                                {keep === ''
                                    ? trans('ServerOS doesn’t delete backups there, so the bucket keeps growing.')
                                    : trans(':provider deletes each backup that many days after it was made.', { provider: providerName })}
                            </span>
                            {account.keepNote ? <span className="text-[12px]/4 text-fg-muted">{account.keepNote}</span> : null}
                            {errors.keep_days ? (
                                <span className="text-[12px]/4 text-status-down" role="alert">
                                    {errors.keep_days}
                                </span>
                            ) : null}
                        </label>

                        {!bucket
                            ? account.options.map((option) => (
                                  <label key={option.key} className="flex flex-col gap-1.5">
                                      <span className={labelClass}>{option.label}</span>
                                      <SelectMenu
                                          value={choices[option.key]}
                                          onValueChange={(value: string) => setChoices((current) => ({ ...current, [option.key]: value }))}
                                          options={option.options}
                                          aria-label={option.label}
                                          className={fieldClass}
                                      />
                                      {option.help ? <span className="text-[12px]/4 text-fg-muted">{option.help}</span> : null}
                                  </label>
                              ))
                            : null}

                        {account.machines.length ? (
                            <div className="flex flex-col">
                                <span className={cn(labelClass, 'pb-1.5')}>{trans('Machines that back up here')}</span>
                                <ul className="flex max-h-56 flex-col overflow-y-auto rounded-[8px] border-[0.5px] border-edge-field bg-surface-field shadow-field">
                                    {account.machines.map((machine) => {
                                        const note = elsewhere(machine.id);
                                        return (
                                            <li key={machine.id} className="flex items-center gap-2.5 border-t-[0.5px] border-edge-field px-2.5 py-2 first:border-t-0">
                                                <DashCheckbox
                                                    value={picked[machine.id]}
                                                    onValueChange={(value) => setPicked((current) => ({ ...current, [machine.id]: value }))}
                                                    label={machine.name}
                                                />
                                                <span className="min-w-0 flex-1 truncate text-[13px]/5 text-fg-primary">{machine.name}</span>
                                                {note ? <span className="truncate text-[12px]/4 text-fg-muted">{note}</span> : null}
                                            </li>
                                        );
                                    })}
                                </ul>
                                {errors.machines ? (
                                    <span className="pt-1.5 text-[12px]/4 text-status-down" role="alert">
                                        {errors.machines}
                                    </span>
                                ) : null}
                            </div>
                        ) : null}

                        {chosen.some((m) => m.schedule === 'off') ? (
                            <label className="flex flex-col gap-1.5">
                                <span className={labelClass}>{trans('Schedule for machines without one')}</span>
                                <SelectMenu value={schedule} onValueChange={(value: string) => setSchedule(value)} options={scheduleOptions} aria-label={trans('Schedule')} className={fieldClass} />
                            </label>
                        ) : null}

                        {!bucket ? (
                            <label className="flex flex-col gap-1.5">
                                <span className={labelClass}>{trans('Destination name')}</span>
                                <input value={name} onChange={(e) => setName(e.target.value)} type="text" maxLength={60} placeholder={providerName} className={fieldClass} />
                            </label>
                        ) : null}

                        {errors.storage ? (
                            <p
                                role="alert"
                                className="rounded-[8px] border-[0.5px] border-[rgba(240,105,90,0.25)] bg-[rgba(240,105,90,0.07)] px-3 py-2.5 text-[12.5px]/[18px] text-fg-secondary"
                            >
                                {errors.storage}
                            </p>
                        ) : null}
                    </div>

                    <div className="flex justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                        <DashButton label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                        <DashButton type="submit" variant="primary" label={bucket ? trans('Save') : trans('Set it up')} loading={processing} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
