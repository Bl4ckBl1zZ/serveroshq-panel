/** resources/js/components/updates/RolloutDialog.vue */
import { useState } from 'react';
import type { FormEvent } from 'react';
import TagChip from '@/ui/components/tags/TagChip';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import AppButton from '@/ui/components/workspace/AppButton';
import MorphHeight from '@/ui/components/workspace/MorphHeight';
import PickerMenu from '@/ui/components/workspace/PickerMenu';
import type { PickerOption } from '@/ui/components/workspace/PickerMenu';
import TickBox from '@/ui/components/workspace/TickBox';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import rolloutRoutes from '@/ui/routes/workspace/updates/rollouts';
import { sendJson } from './updates';
import type { Rollout, TagChoice, UpdatesMachine, UpdatesPackage } from './updates';

type Segment<V> = { value: V; label: string };

const label = 'text-[13px]/5 font-medium text-(--ds-text-muted)';

function versionOptions(pkg: UpdatesPackage): PickerOption<string>[] {
    return [...pkg.versions]
        .sort((a, b) => a.release.localeCompare(b.release) || b.machineIds.length - a.machineIds.length)
        .map((v) => ({
            value: v.version,
            label: v.version,
            hint: trans(v.machineIds.length === 1 ? ':os · :count machine' : ':os · :count machines', { os: v.os ?? v.release, count: String(v.machineIds.length) }),
        }));
}

/** The most offered version of each package, the default pick. */
function defaultVersions(packages: UpdatesPackage[]): Record<string, string> {
    return Object.fromEntries(packages.map((pkg) => [pkg.name, [...pkg.versions].sort((a, b) => b.machineIds.length - a.machineIds.length)[0]?.version ?? '']));
}

function Segments<V extends string>({ options, value, onPick, className, disabled }: { options: Segment<V>[]; value: V; onPick: (value: V) => void; className?: string; disabled?: (value: V) => boolean }) {
    return (
        <div className={className ?? 'ds-segments self-start'} role="group">
            {options.map((option) => (
                <button
                    key={option.value}
                    type="button"
                    className={disabled ? 'cursor-pointer disabled:cursor-not-allowed disabled:opacity-50' : 'cursor-pointer'}
                    aria-pressed={value === option.value}
                    disabled={disabled?.(option.value)}
                    onClick={() => onPick(option.value)}
                >
                    {option.label}
                </button>
            ))}
        </div>
    );
}

export default function RolloutDialog({
    packages,
    machines,
    tags,
    open,
    onOpenChange,
    onCreated,
}: {
    packages: UpdatesPackage[];
    machines: UpdatesMachine[];
    tags: TagChoice[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCreated?: (rollout: Rollout) => void;
}) {
    const page = usePage<{ workspace: { slug: string } }>();

    const [mode, setMode] = useState<'latest' | 'exact'>('latest');
    const [versions, setVersions] = useState<Record<string, string>>(() => defaultVersions(packages));
    const [allowDowngrade, setAllowDowngrade] = useState(false);
    const [target, setTarget] = useState<'all' | 'pick' | 'tag'>('all');
    const [picked, setPicked] = useState<number[]>([]);
    const [tagId, setTagId] = useState<number | null>(null);
    const [pace, setPace] = useState<'once' | 'batches'>('once');
    const [batchSize, setBatchSize] = useState(2);
    const [stopOnFailure, setStopOnFailure] = useState(true);
    const [reboot, setReboot] = useState<'never' | 'if_required'>('never');
    const [when, setWhen] = useState<'now' | 'later'>('now');
    const [at, setAt] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [sending, setSending] = useState(false);

    useWatch(open, (value) => {
        if (!value) return;
        setMode('latest');
        setVersions(defaultVersions(packages));
        setAllowDowngrade(false);
        setTarget('all');
        setPicked([]);
        setTagId(null);
        setPace('once');
        setBatchSize(2);
        setStopOnFailure(true);
        setReboot('never');
        setWhen('now');
        setAt('');
        setError(null);
    });

    const byId = new Map(machines.map((machine) => [machine.id, machine]));
    const canExact = packages.every((pkg) => pkg.versions.length > 0);

    const eligible: UpdatesMachine[] = (() => {
        let ids: Set<number>;
        if (mode === 'exact') {
            ids = new Set(machines.map((m) => m.id));
            for (const pkg of packages) {
                const version = pkg.versions.find((v) => v.version === versions[pkg.name]);
                const offering = new Set(version?.machineIds ?? []);
                ids = new Set([...ids].filter((id) => offering.has(id)));
            }
        } else {
            ids = new Set(packages.flatMap((pkg) => pkg.machineIds));
        }

        return [...ids]
            .map((id) => byId.get(id))
            .filter((m): m is UpdatesMachine => m !== undefined)
            .sort((a, b) => a.name.localeCompare(b.name));
    })();

    const chosenTag = tags.find((t) => t.id === tagId) ?? null;

    // A pick that is no longer eligible drops out, like the watch on eligible did.
    const chosen: UpdatesMachine[] =
        target === 'pick' ? eligible.filter((m) => picked.includes(m.id)) : target === 'tag' ? eligible.filter((m) => chosenTag?.machineIds.includes(m.id)) : eligible;

    const offline = chosen.filter((m) => !m.online).length;
    const tooOld = mode === 'exact' ? chosen.filter((m) => !m.canVersions).length : chosen.filter((m) => !m.canPick).length;

    const modes: Segment<'latest' | 'exact'>[] = [
        { value: 'latest', label: trans('Latest available') },
        { value: 'exact', label: trans('Exact version') },
    ];
    const targets: Segment<'all' | 'pick' | 'tag'>[] = [
        { value: 'all', label: trans('All with the update') },
        { value: 'pick', label: trans('Pick') },
        ...(tags.length ? [{ value: 'tag' as const, label: trans('A tag') }] : []),
    ];
    const paces: Segment<'once' | 'batches'>[] = [
        { value: 'once', label: trans('All at once') },
        { value: 'batches', label: trans('In batches') },
    ];
    const reboots: Segment<'never' | 'if_required'>[] = [
        { value: 'never', label: trans('Don’t restart') },
        { value: 'if_required', label: trans('Restart if needed') },
    ];
    const whens: Segment<'now' | 'later'>[] = [
        { value: 'now', label: trans('Now') },
        { value: 'later', label: trans('Later') },
    ];
    const tagOptions: PickerOption<number | null>[] = [
        { value: null, label: trans('Pick a tag') },
        ...tags.map((t) => ({
            value: t.id,
            label: t.name,
            hint: trans(t.machineIds.length === 1 ? ':count machine' : ':count machines', { count: String(t.machineIds.length) }),
        })),
    ];

    const packageLine = packages.map((p) => p.name).join(', ');

    const ready =
        chosen.length > 0 && (mode === 'latest' || packages.every((p) => versions[p.name])) && (when === 'now' || at !== '') && (pace === 'once' || batchSize >= 1);

    const count = chosen.length;
    const submitLabel =
        when === 'later'
            ? count === 1
                ? trans('Plan for 1 machine')
                : trans('Plan for :count machines', { count: String(count) })
            : count === 1
              ? trans('Roll out to 1 machine')
              : trans('Roll out to :count machines', { count: String(count) });

    function togglePick(id: number, on: boolean): void {
        setPicked((current) => (on ? [...new Set([...current, id])] : current.filter((n) => n !== id)));
    }

    async function submit(event: FormEvent): Promise<void> {
        event.preventDefault();
        if (!ready || sending) return;
        setSending(true);
        setError(null);
        try {
            const { rollout } = await sendJson<{ rollout: Rollout }>('POST', onWorkspace(rolloutRoutes.store(page.props.workspace.slug)).url, {
                packages: packages.map((p) => ({ name: p.name, version: mode === 'exact' ? versions[p.name] : null })),
                mode,
                allow_downgrade: mode === 'exact' ? allowDowngrade : false,
                machines: chosen.map((m) => m.id),
                batch_size: pace === 'batches' ? batchSize : null,
                stop_on_failure: pace === 'batches' ? stopOnFailure : true,
                reboot,
                scheduled_for: when === 'later' ? new Date(at).toISOString() : null,
            });
            toast.success(rollout.scheduledFor ? trans('Rollout planned.') : trans('Rollout started.'));
            onOpenChange(false);
            onCreated?.(rollout);
        } catch (cause) {
            setError(errorMessage(cause));
        } finally {
            setSending(false);
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{trans('Roll out updates')}</DialogTitle>
                    <DialogDescription className="max-h-20 overflow-y-auto font-ui-mono text-xs/5 break-words">{packageLine}</DialogDescription>
                </DialogHeader>

                <MorphHeight>
                    <form className="flex max-h-[65svh] flex-col gap-5 overflow-y-auto" onSubmit={(e) => void submit(e)}>
                        <div className="flex flex-col gap-2">
                            <span className={label}>{trans('Version')}</span>
                            <Segments options={modes} value={mode} onPick={setMode} disabled={(value) => value === 'exact' && !canExact} />
                            {mode === 'exact' ? (
                                <>
                                    {packages.map((pkg) => (
                                        <div key={pkg.name} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-center gap-3">
                                            <span className="truncate font-ui-mono text-xs/5">{pkg.name}</span>
                                            <PickerMenu
                                                value={versions[pkg.name] ?? ''}
                                                onValueChange={(value) => setVersions((current) => ({ ...current, [pkg.name]: value }))}
                                                options={versionOptions(pkg)}
                                            />
                                        </div>
                                    ))}
                                    <label className="flex items-center justify-between gap-3 text-[13px]/5 text-(--ds-text-secondary)">
                                        {trans('Allow going back to an older version')}
                                        <ToggleSwitch value={allowDowngrade} onValueChange={setAllowDowngrade} label={trans('Allow going back to an older version')} />
                                    </label>
                                    <p className="text-[12.5px]/4.5 text-(--ds-text-muted)">
                                        {trans('Versions differ between OS releases, so only machines offering the version you pick are in.')}
                                    </p>
                                </>
                            ) : null}
                        </div>

                        <div className="flex flex-col gap-2">
                            <span className={label}>{trans('Machines')}</span>
                            <Segments options={targets} value={target} onPick={setTarget} />
                            {target === 'tag' ? (
                                <div className="flex flex-wrap items-center gap-2">
                                    <PickerMenu value={tagId} onValueChange={setTagId} options={tagOptions} />
                                    {chosenTag ? <TagChip name={chosenTag.name} color={chosenTag.color} /> : null}
                                </div>
                            ) : null}
                            {target === 'pick' ? (
                                <ul className="max-h-48 divide-y divide-(--ds-divider) overflow-y-auto rounded-[10px] border border-(--ds-border)">
                                    {eligible.map((machine) => (
                                        <li key={machine.id}>
                                            <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2 text-[13px]/5 hover:bg-(--ds-row-hover)">
                                                <TickBox value={picked.includes(machine.id)} onValueChange={(on) => togglePick(machine.id, on)} />
                                                <span className="truncate font-medium">{machine.name}</span>
                                                <span className="ml-auto truncate text-(--ds-text-faint)">{machine.os}</span>
                                            </label>
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                            <p className="text-[13px]/5 text-(--ds-text-muted)">
                                {chosen.length
                                    ? chosen.length === 1
                                        ? trans('Runs on :names.', { names: chosen[0].name })
                                        : trans('Runs on :count machines: :names.', {
                                              count: String(chosen.length),
                                              names:
                                                  chosen
                                                      .slice(0, 4)
                                                      .map((m) => m.name)
                                                      .join(', ') + (chosen.length > 4 ? ` +${chosen.length - 4}` : ''),
                                          })
                                    : trans('No machines picked yet.')}
                                {offline
                                    ? ' ' +
                                      trans(
                                          offline === 1
                                              ? '1 is offline now and is skipped if it’s still offline at its turn.'
                                              : ':count are offline now and are skipped if they’re still offline at their turn.',
                                          { count: String(offline) },
                                      )
                                    : null}
                                {tooOld
                                    ? ' ' +
                                      trans(
                                          tooOld === 1
                                              ? '1 has a daemon too old for this and is skipped. Update it with sudo serverosd update.'
                                              : ':count have a daemon too old for this and are skipped. Update them with sudo serverosd update.',
                                          { count: String(tooOld) },
                                      )
                                    : null}
                            </p>
                        </div>

                        <div className="flex flex-col gap-2">
                            <span className={label}>{trans('How')}</span>
                            <Segments options={paces} value={pace} onPick={setPace} />
                            {pace === 'batches' ? (
                                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px]/5 text-(--ds-text-secondary)">
                                    <label className="flex items-center gap-2">
                                        {trans('Machines at a time')}
                                        <input
                                            value={Number.isNaN(batchSize) ? '' : batchSize}
                                            onChange={(e) => setBatchSize(e.target.valueAsNumber)}
                                            type="number"
                                            min="1"
                                            max="1000"
                                            className="h-8 w-16 rounded-[8px] border border-(--ds-border) bg-(--ds-field) px-2 text-[13px] tabular-nums outline-none focus-visible:border-(--ds-border-hover)"
                                        />
                                    </label>
                                    <label className="flex items-center gap-2">
                                        <ToggleSwitch value={stopOnFailure} onValueChange={setStopOnFailure} label={trans('Stop if one fails')} />
                                        {trans('Stop if one fails')}
                                    </label>
                                </div>
                            ) : null}
                        </div>

                        <div className="flex flex-col gap-2">
                            <span className={label}>{trans('Restarts')}</span>
                            <Segments options={reboots} value={reboot} onPick={setReboot} />
                            {reboot === 'if_required' ? (
                                <p className="text-[12.5px]/4.5 text-(--ds-text-muted)">
                                    {trans('A machine restarts after its install only if an update needs it. Alerts about it are held for 10 minutes.')}
                                </p>
                            ) : null}
                        </div>

                        <div className="flex flex-col gap-2">
                            <span className={label}>{trans('When')}</span>
                            <div className="flex flex-wrap items-center gap-3">
                                <Segments options={whens} value={when} onPick={setWhen} className="ds-segments" />
                                {when === 'later' ? (
                                    <input
                                        value={at}
                                        onChange={(e) => setAt(e.target.value)}
                                        type="datetime-local"
                                        aria-label={trans('Start at')}
                                        className="h-8 rounded-[8px] border border-(--ds-border) bg-(--ds-field) px-2 text-[13px] tabular-nums outline-none focus-visible:border-(--ds-border-hover)"
                                    />
                                ) : null}
                            </div>
                        </div>

                        {error ? <p className="text-[13px]/5 text-(--ds-red)">{error}</p> : null}

                        <div className="flex items-center justify-end gap-2">
                            <AppButton size="sm" onClick={() => onOpenChange(false)}>
                                {trans('Cancel')}
                            </AppButton>
                            <AppButton size="sm" variant="primary" type="submit" disabled={!ready || sending}>
                                {submitLabel}
                            </AppButton>
                        </div>
                    </form>
                </MorphHeight>
            </DialogContent>
        </Dialog>
    );
}
