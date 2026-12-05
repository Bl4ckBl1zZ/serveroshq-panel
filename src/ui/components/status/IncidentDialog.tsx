/** resources/js/components/status/IncidentDialog.vue */
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuOption } from '@/ui/components/ui/select';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, useForm, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import statusIncidentsRoutes from '@/ui/routes/workspace/status-incidents';

export type Incident = {
    id: number;
    title: string;
    impact: 'degraded' | 'partial' | 'major';
    state: 'investigating' | 'identified' | 'monitoring' | 'resolved';
    machine: string | null;
    machineId: number | null;
    startedAt: string;
    resolvedAt: string | null;
    updates: { state: string; message: string; at: string }[];
};

type FormData = {
    title: string;
    impact: string;
    state: string;
    message: string;
    machine_id: number | null;
};

const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';
const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';
const textareaClass =
    'rounded-md border border-input bg-transparent px-3 py-2 text-[13px]/5 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30';

function when(iso: string): string {
    return new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function IncidentDialog({
    open,
    onOpenChange,
    incident,
    machines,
    canManage,
}: {
    open: boolean;
    onOpenChange?: (value: boolean) => void;
    incident: Incident | null;
    machines: { id: number; name: string }[];
    canManage: boolean;
}) {
    const page = usePage<{ workspace: { slug: string } }>();

    const impacts = [
        { value: 'degraded', label: trans('Degraded') },
        { value: 'partial', label: trans('Partial outage') },
        { value: 'major', label: trans('Major outage') },
    ];
    const states = [
        { value: 'investigating', label: trans('Investigating') },
        { value: 'identified', label: trans('Identified') },
        { value: 'monitoring', label: trans('Monitoring') },
        { value: 'resolved', label: trans('Resolved') },
    ];
    const machineOptions: SelectMenuOption<number | null>[] = [{ value: null, label: trans('No machine') }, ...machines.map((machine) => ({ value: machine.id, label: machine.name }))];
    const stateLabel = (state: string) => states.find((s) => s.value === state)?.label ?? state;
    const impactLabel = (impact: string) => impacts.find((i) => i.value === impact)?.label ?? impact;

    const form = useForm<FormData>({
        title: '',
        impact: 'partial',
        state: 'investigating',
        message: '',
        machine_id: null,
    });

    useWatch(open, (isOpen) => {
        if (!isOpen) return;
        form.setData({
            ...form.data,
            title: '',
            message: '',
            machine_id: null,
            impact: incident?.impact ?? 'partial',
            state: !incident ? 'investigating' : incident.resolvedAt ? 'investigating' : incident.state === 'investigating' ? 'identified' : 'monitoring',
        });
        form.clearErrors();
    });

    function submit(): void {
        const done = {
            preserveScroll: true,
            onSuccess: () => onOpenChange?.(false),
        };
        if (incident) {
            form.transform((data) => ({ state: data.state, message: data.message, impact: data.impact }));
            form.post(onWorkspace(statusIncidentsRoutes.update({ workspace: page.props.workspace.slug, incident: incident.id })).url, done);
        } else {
            form.transform((data) => data);
            form.post(onWorkspace(statusIncidentsRoutes.store(page.props.workspace.slug)).url, done);
        }
    }

    function remove(): void {
        if (!incident) return;
        if (!window.confirm(trans('Delete “:title”? It goes from the status page for good.', { title: incident.title }))) return;
        router.delete(onWorkspace(statusIncidentsRoutes.destroy({ workspace: page.props.workspace.slug, incident: incident.id })).url, {
            preserveScroll: true,
            onSuccess: () => onOpenChange?.(false),
        });
    }

    const errors = form.errors as Partial<Record<keyof FormData, string>>;

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent className="workspace-panel ds-modal max-h-[90dvh] gap-0 overflow-y-auto p-0 font-ui text-foreground sm:max-w-lg">
                <form
                    className="flex flex-col"
                    onSubmit={(e) => {
                        e.preventDefault();
                        submit();
                    }}
                >
                    <div className="flex flex-col gap-1 px-5 pt-5">
                        <DialogTitle className="text-base/6 font-semibold">{incident ? incident.title : trans('New incident')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                            {incident ? (
                                <>
                                    {incident.resolvedAt ? stateLabel('resolved') : impactLabel(incident.impact)} · {incident.machine ?? trans('Workspace page')} ·{' '}
                                    {when(incident.startedAt)}
                                </>
                            ) : (
                                trans('Shown on your status pages straight away, in your words.')
                            )}
                        </DialogDescription>
                    </div>

                    {incident ? (
                        <ol className="mx-5 mt-4 flex flex-col gap-3 border-l border-(--ds-divider) pl-4">
                            {incident.updates.map((entry, index) => (
                                <li key={index} className="text-[13px]/5">
                                    <span className="font-medium">{stateLabel(entry.state)}</span>
                                    <span className="text-(--ds-text-faint)"> · {when(entry.at)}</span>
                                    <p className="whitespace-pre-line text-(--ds-text-secondary)">{entry.message}</p>
                                </li>
                            ))}
                        </ol>
                    ) : null}

                    {canManage ? (
                        <div className="flex flex-col gap-4 p-5">
                            {!incident ? (
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="incident-title" className={labelClass}>
                                        {trans('Title')}
                                    </label>
                                    <Input
                                        id="incident-title"
                                        value={form.data.title}
                                        onChange={(e) => form.setData('title', e.target.value)}
                                        maxLength={120}
                                        autoComplete="off"
                                        placeholder={trans('Checkout is failing')}
                                        required
                                    />
                                    <InputError message={errors.title} />
                                </div>
                            ) : null}

                            <div className="flex flex-col gap-1.5">
                                <span className={labelClass}>{trans('Impact')}</span>
                                <div className="ds-segments self-start" role="group" aria-label={trans('Impact')}>
                                    {impacts.map((impact) => (
                                        <button
                                            key={impact.value}
                                            type="button"
                                            className={cn('cursor-pointer', focusRing)}
                                            aria-pressed={form.data.impact === impact.value}
                                            onClick={() => form.setData('impact', impact.value)}
                                        >
                                            {impact.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <span className={labelClass}>{trans('Status')}</span>
                                <div className="ds-segments self-start" role="group" aria-label={trans('Status')}>
                                    {(incident ? states : states.filter((s) => s.value !== 'resolved')).map((state) => (
                                        <button
                                            key={state.value}
                                            type="button"
                                            className={cn('cursor-pointer', focusRing)}
                                            aria-pressed={form.data.state === state.value}
                                            onClick={() => form.setData('state', state.value)}
                                        >
                                            {state.label}
                                        </button>
                                    ))}
                                </div>
                                <InputError message={errors.state} />
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <label htmlFor="incident-message" className={labelClass}>
                                    {incident ? trans('Update') : trans('Message')}
                                </label>
                                <textarea
                                    id="incident-message"
                                    value={form.data.message}
                                    onChange={(e) => form.setData('message', e.target.value)}
                                    rows={3}
                                    maxLength={5000}
                                    required
                                    className={textareaClass}
                                    placeholder={
                                        form.data.state === 'resolved'
                                            ? trans('It’s fixed, and everything is working again.')
                                            : incident
                                              ? trans('What’s changed since the last update.')
                                              : trans('We’re looking into it.')
                                    }
                                />
                                <InputError message={errors.message} />
                            </div>

                            {!incident && machines.length ? (
                                <div className="flex items-center justify-between gap-4">
                                    <span className="flex flex-col">
                                        <label htmlFor="incident-machine" className="text-[13px]/5 font-medium">
                                            {trans('Machine')}
                                        </label>
                                        <span className="text-xs/4 text-(--ds-text-muted)">{trans('Also shows it on that machine’s status page.')}</span>
                                    </span>
                                    <SelectMenu
                                        id="incident-machine"
                                        value={form.data.machine_id}
                                        onValueChange={(value: number | null) => form.setData('machine_id', value)}
                                        options={machineOptions}
                                        className="ds-raised-button h-8 max-w-44 text-[13px]"
                                    />
                                </div>
                            ) : null}
                        </div>
                    ) : (
                        <div className="h-5" />
                    )}

                    {canManage ? (
                        <div className="flex items-center gap-2 border-t border-(--ds-border) px-4 py-3">
                            {incident ? (
                                <AppButton size="sm" variant="quiet" className="text-(--ds-red)!" onClick={remove}>
                                    {trans('Delete')}
                                </AppButton>
                            ) : null}
                            <span className="grow" />
                            <AppButton size="sm" variant="quiet" onClick={() => onOpenChange?.(false)}>
                                {trans('Cancel')}
                            </AppButton>
                            <SubmitButton
                                label={!incident ? trans('Post incident') : form.data.state === 'resolved' ? trans('Resolve') : trans('Post update')}
                                busyLabel={trans('Posting…')}
                                processing={form.processing}
                            />
                        </div>
                    ) : null}
                </form>
            </DialogContent>
        </Dialog>
    );
}
