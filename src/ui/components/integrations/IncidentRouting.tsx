/** resources/js/components/integrations/IncidentRouting.vue */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashTray from '@/ui/components/dash/DashTray';
import DashUnitField from '@/ui/components/dash/DashUnitField';
import FilterPills from '@/ui/components/dash/FilterPills';
import { getJson } from '@/ui/components/integrations/incidents';
import type { LinearOptions, LinearRouting, PagerDutyRouting } from '@/ui/components/integrations/incidents';
import { SelectMenu } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, useForm } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import integrationRoutes from '@/ui/routes/workspace/integrations';
import { update as updateRouting } from '@/ui/routes/workspace/integrations/routing';

type Props = {
    provider: 'pagerduty' | 'linear';
    routing: PagerDutyRouting | LinearRouting;
    workspaceSlug: string;
    integrationId: number;
    disabled?: boolean;
};

type PdForm = { monitors: 'all' | 'some' | 'none'; monitor_ids: number[]; machines: boolean; cves: boolean };
type LnForm = { team: string; project: string; label: string; monitors: boolean; minutes: number; machines: boolean; cves: boolean };

function pdValues(pd: PagerDutyRouting | null): PdForm {
    return { monitors: pd?.monitors ?? 'all', monitor_ids: [...(pd?.monitor_ids ?? [])], machines: pd?.machines ?? true, cves: pd?.cves ?? true };
}

function lnValues(ln: LinearRouting | null): LnForm {
    return {
        team: ln?.team?.id ?? '',
        project: ln?.project?.id ?? '',
        label: ln?.label?.id ?? '',
        monitors: ln?.monitors ?? true,
        minutes: ln?.minutes ?? 10,
        machines: ln?.machines ?? true,
        cves: ln?.cves ?? true,
    };
}

const row = 'flex items-start justify-between gap-4 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0';
const rowTitle = 'text-[13px]/5 tracking-[-0.005em] text-fg-primary';
const rowHelp = 'text-[12px]/4 tracking-[-0.005em] text-fg-muted';

export default function IncidentRouting({ provider, routing, workspaceSlug, integrationId, disabled = false }: Props) {
    const args = { workspace: workspaceSlug, integration: integrationId };
    const pd = provider === 'pagerduty' ? (routing as PagerDutyRouting) : null;
    const ln = provider === 'linear' ? (routing as LinearRouting) : null;

    const pdForm = useForm<PdForm>(pdValues(pd));
    const lnForm = useForm<LnForm>(lnValues(ln));

    useWatch(routing, () => {
        if (pd) {
            const values = pdValues(pd);
            pdForm.setDefaults(values);
            pdForm.setData(values);
        }
        if (ln) {
            const values = lnValues(ln);
            lnForm.setDefaults(values);
            lnForm.setData(values);
        }
    });

    const monitorChoices = [
        { value: 'all' as const, label: trans('All') },
        { value: 'some' as const, label: trans('Some') },
        { value: 'none' as const, label: trans('None') },
    ];

    function toggleMonitor(id: number, on: boolean): void {
        pdForm.setData('monitor_ids', on ? [...new Set([...pdForm.data.monitor_ids, id])] : pdForm.data.monitor_ids.filter((m) => m !== id));
    }

    const [options, setOptions] = useState<LinearOptions | null>(null);
    const [optionsError, setOptionsError] = useState<string | null>(null);
    const [loadingOptions, setLoadingOptions] = useState(false);

    const optionsAsked = useRef(0);

    async function loadOptions(team: string): Promise<void> {
        const ticket = ++optionsAsked.current;
        setLoadingOptions(true);
        setOptionsError(null);
        try {
            const loaded = await getJson<LinearOptions>(onWorkspace(integrationRoutes.options(args, { query: team ? { team } : {} })).url);
            if (ticket === optionsAsked.current) setOptions(loaded);
        } catch (e) {
            if (ticket === optionsAsked.current) setOptionsError(e instanceof Error ? e.message : String(e));
        } finally {
            if (ticket === optionsAsked.current) setLoadingOptions(false);
        }
    }

    const onMount = useEffectEvent(() => {
        if (provider === 'linear') void loadOptions(lnForm.data.team);
    });
    useEffect(() => {
        const timer = setTimeout(onMount);
        return () => clearTimeout(timer);
    }, []);

    function pickTeam(team: string | number | null): void {
        const value = String(team ?? '');
        lnForm.setData((data) => ({ ...data, team: value, project: '', label: '' }));
        void loadOptions(value);
    }

    const teamOptions = (options?.teams ?? (ln?.team ? [ln.team] : [])).map((t) => ({ value: t.id, label: t.key ? `${t.name} (${t.key})` : t.name }));
    const projectOptions = [{ value: '', label: trans('No project') }, ...(options?.projects ?? (ln?.project ? [ln.project] : [])).map((p) => ({ value: p.id, label: p.name }))];
    const labelOptions = [{ value: '', label: trans('No label') }, ...(options?.labels ?? (ln?.label ? [ln.label] : [])).map((l) => ({ value: l.id, label: l.name }))];

    const form = provider === 'pagerduty' ? pdForm : lnForm;

    function save(): void {
        const url = onWorkspace(updateRouting(args)).url;
        if (provider === 'pagerduty') {
            pdForm.put(url, { preserveScroll: true });
        } else {
            lnForm.transform((data) => ({ ...data, project: data.project || null, label: data.label || null }));
            lnForm.put(url, { preserveScroll: true });
        }
    }

    const [testing, setTesting] = useState(false);

    function sendTest(): void {
        router.post(
            onWorkspace(integrationRoutes.test(args)).url,
            {},
            {
                preserveScroll: true,
                onStart: () => setTesting(true),
                onFinish: () => setTesting(false),
            },
        );
    }

    const errors = form.errors as Record<string, string>;
    const firstError = Object.values(errors)[0] ?? null;

    return (
        <DashTray
            icon="sliders"
            title={provider === 'pagerduty' ? trans('What pages it') : trans('Issues')}
            meta={provider === 'linear' && ln?.team ? trans('In :team', { team: ln.team.name }) : undefined}
            panelClass="py-0.5"
            actions={provider === 'pagerduty' ? <DashButton size="sm" label={trans('Send a test event')} loading={testing} disabled={disabled} onClick={sendTest} /> : undefined}
        >
            <form
                className="flex flex-col"
                onSubmit={(e) => {
                    e.preventDefault();
                    save();
                }}
            >
                {pd ? (
                    <>
                        <div className={row}>
                            <span className="flex min-w-0 flex-col gap-0.5">
                                <span className={rowTitle}>{trans('Monitors going down')}</span>
                                <span className={rowHelp}>
                                    {trans('Triggers as soon as a monitor is confirmed down, and resolves when it’s back up. Muted and paused monitors don’t page.')}
                                </span>
                            </span>
                            <FilterPills value={pdForm.data.monitors} onValueChange={(value) => pdForm.setData('monitors', value)} options={monitorChoices} label={trans('Monitors going down')} />
                        </div>
                        {pdForm.data.monitors === 'some' ? (
                            <ul className="flex max-h-60 flex-col overflow-y-auto border-t-[0.5px] border-edge-tray-panel px-3.5 py-1.5" aria-label={trans('Monitors that page')}>
                                {pd.monitorOptions.map((monitor) => (
                                    <li key={monitor.id} className="group/row flex items-center gap-2.5 py-1.5">
                                        <DashCheckbox value={pdForm.data.monitor_ids.includes(monitor.id)} label={monitor.name} onValueChange={(on) => toggleMonitor(monitor.id, on)} />
                                        <span className="truncate text-[13px]/5 text-fg-secondary">{monitor.name}</span>
                                    </li>
                                ))}
                                {!pd.monitorOptions.length ? <li className="py-1.5 text-[13px]/5 text-fg-muted">{trans('No monitors yet.')}</li> : null}
                            </ul>
                        ) : null}
                        <div className={row}>
                            <span className="flex min-w-0 flex-col gap-0.5">
                                <span className={rowTitle}>{trans('Machines that stop reporting')}</span>
                                <span className={rowHelp}>
                                    {trans('After five minutes without a report. Resolves when it reports again. Machines in maintenance or set to development don’t page.')}
                                </span>
                            </span>
                            <DashSwitch value={pdForm.data.machines} onValueChange={(value) => pdForm.setData('machines', value)} label={trans('Machines that stop reporting')} />
                        </div>
                        <div className={row}>
                            <span className="flex min-w-0 flex-col gap-0.5">
                                <span className={rowTitle}>{trans('Critical CVEs being exploited')}</span>
                                <span className={rowHelp}>{trans('A critical CVE on CISA’s exploited list turns up on a machine. Resolves when no machine has it.')}</span>
                            </span>
                            <DashSwitch value={pdForm.data.cves} onValueChange={(value) => pdForm.setData('cves', value)} label={trans('Critical CVEs being exploited')} />
                        </div>
                    </>
                ) : ln ? (
                    <>
                        <div className={row}>
                            <span className="flex min-w-0 flex-col gap-0.5">
                                <span className={rowTitle}>{trans('Team')}</span>
                                <span className={rowHelp}>{ln.done ? trans('Fixed issues move to :state.', { state: ln.done.name }) : trans('Where ServerOS opens issues.')}</span>
                            </span>
                            <SelectMenu
                                value={lnForm.data.team}
                                className="ds-raised-button h-8 w-52 text-[13px]"
                                options={teamOptions}
                                placeholder={loadingOptions ? trans('Loading') : trans('Pick a team')}
                                disabled={disabled}
                                onValueChange={pickTeam}
                            />
                        </div>
                        {lnForm.data.team ? (
                            <div className={row}>
                                <span className={rowTitle}>{trans('Project')}</span>
                                <SelectMenu
                                    value={lnForm.data.project}
                                    onValueChange={(value: string) => lnForm.setData('project', value)}
                                    className="ds-raised-button h-8 w-52 text-[13px]"
                                    options={projectOptions}
                                    disabled={disabled || loadingOptions}
                                />
                            </div>
                        ) : null}
                        {lnForm.data.team ? (
                            <div className={row}>
                                <span className={rowTitle}>{trans('Label')}</span>
                                <SelectMenu
                                    value={lnForm.data.label}
                                    onValueChange={(value: string) => lnForm.setData('label', value)}
                                    className="ds-raised-button h-8 w-52 text-[13px]"
                                    options={labelOptions}
                                    disabled={disabled || loadingOptions}
                                />
                            </div>
                        ) : null}
                        {optionsError ? (
                            <p className="border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                                {optionsError}
                            </p>
                        ) : null}
                        <div className={row}>
                            <span className="flex min-w-0 flex-col gap-0.5">
                                <span className={rowTitle}>{trans('Monitors that stay down')}</span>
                                <span className={rowHelp}>{trans('Opens an issue once a monitor has been down this long, and closes it when it’s back.')}</span>
                            </span>
                            <span className="flex shrink-0 items-center gap-2.5">
                                {lnForm.data.monitors ? (
                                    <DashUnitField
                                        value={lnForm.data.minutes}
                                        onValueChange={(value) => lnForm.setData('minutes', value as number)}
                                        number
                                        unit={trans('min')}
                                        aria-label={trans('Minutes')}
                                        inputClass="font-ui-mono"
                                        type="number"
                                        min="0"
                                        max="1440"
                                    />
                                ) : null}
                                <DashSwitch value={lnForm.data.monitors} onValueChange={(value) => lnForm.setData('monitors', value)} label={trans('Monitors that stay down')} />
                            </span>
                        </div>
                        <div className={row}>
                            <span className="flex min-w-0 flex-col gap-0.5">
                                <span className={rowTitle}>{trans('Machines that stay offline')}</span>
                                <span className={rowHelp}>{trans('After the same wait without a report. Comments and closes it when the machine reports again.')}</span>
                            </span>
                            <DashSwitch value={lnForm.data.machines} onValueChange={(value) => lnForm.setData('machines', value)} label={trans('Machines that stay offline')} />
                        </div>
                        <div className={row}>
                            <span className="flex min-w-0 flex-col gap-0.5">
                                <span className={rowTitle}>{trans('Critical CVEs')}</span>
                                <span className={rowHelp}>
                                    {trans('One issue a CVE, with the machines and the fixed version. Comments when more machines have it, and closes it when none do.')}
                                </span>
                            </span>
                            <DashSwitch value={lnForm.data.cves} onValueChange={(value) => lnForm.setData('cves', value)} label={trans('Critical CVEs')} />
                        </div>
                    </>
                ) : null}

                <div className="flex items-center gap-2.5 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5">
                    <span className={cn('min-w-0 flex-1 text-[12px]/4', firstError ? 'text-status-down' : 'text-fg-muted')} role={firstError ? 'alert' : undefined}>
                        {firstError ?? (form.isDirty ? trans('Not saved yet.') : trans('Saved.'))}
                    </span>
                    <DashButton
                        type="submit"
                        size="sm"
                        variant="primary"
                        label={trans('Save')}
                        loading={form.processing}
                        disabled={disabled || !form.isDirty || (provider === 'linear' && !lnForm.data.team)}
                    />
                </div>
            </form>
        </DashTray>
    );
}
