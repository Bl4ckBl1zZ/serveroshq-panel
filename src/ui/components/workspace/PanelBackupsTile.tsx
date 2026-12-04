/** resources/js/components/workspace/PanelBackupsTile.vue */
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import DashButton from '@/ui/components/dash/DashButton';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuOption } from '@/ui/components/ui/select';
import SettingsSection from '@/ui/components/workspace/settings/SettingsSection';
import { trans } from '@/ui/lib/i18n';
import { useForm, usePage } from '@/ui/lib/inertia';
import { useWatch } from '@/ui/lib/hooks';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import panelBackupRoutes from '@/ui/routes/workspace/panel-backups';

export type PanelBackupsState = {
    frequency: 'daily' | 'weekly';
    time: string;
    weekday: number;
    keep: number;
    updater: boolean;
};

const fieldLabel = 'text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary';
const select =
    'h-[34px] w-full rounded-[7px] border-[0.5px] border-edge-row bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-[inset_0_1px_2px_rgb(0_0_0/0.4)] transition-colors hover:border-edge-strong';

/** v-model.number: a number when it parses, the raw text otherwise. */
function asNumber(value: string): number | string {
    const n = parseFloat(value);
    return Number.isNaN(n) ? value : n;
}

export default function PanelBackupsTile({ state }: { state: PanelBackupsState }) {
    const page = usePage<{ workspace: { slug: string } }>();

    const form = useForm<{ frequency: 'daily' | 'weekly'; time: string; weekday: number; keep: number | string }>({
        frequency: state.frequency,
        time: state.time,
        weekday: state.weekday,
        keep: state.keep,
    });

    useWatch(state, (next) => {
        const values = { frequency: next.frequency, time: next.time, weekday: next.weekday, keep: next.keep };
        form.setDefaults(values);
        form.setData(values);
    });

    const frequencies: SelectMenuOption<'daily' | 'weekly'>[] = [
        { value: 'daily', label: trans('Every day') },
        { value: 'weekly', label: trans('Every week') },
    ];

    // Cron counts Sunday as 0; the list starts on Monday.
    const weekdays: SelectMenuOption<number>[] = [
        { value: 1, label: trans('Monday') },
        { value: 2, label: trans('Tuesday') },
        { value: 3, label: trans('Wednesday') },
        { value: 4, label: trans('Thursday') },
        { value: 5, label: trans('Friday') },
        { value: 6, label: trans('Saturday') },
        { value: 0, label: trans('Sunday') },
    ];

    const hint = [
        trans('In the server’s time zone. Each backup has the database, storage and .env.'),
        state.updater
            ? trans('The server picks up a change within a minute.')
            : trans('The server picks up a change after its next backup, or right away with serveros-panel schedule.'),
    ].join(' ');

    function save(e: FormEvent): void {
        e.preventDefault();
        form.put(onWorkspace(panelBackupRoutes.update(page.props.workspace.slug)).url, { preserveScroll: true, only: ['panelBackups'] });
    }

    return (
        <SettingsSection
            id="backups"
            icon="zip-fill"
            title={trans('Backups')}
            description={trans('When the server backs up ServerOS, and how many it keeps.')}
            padded={false}
            footer={<DashButton variant="primary" type="submit" form="panel-backups-form" label={trans('Save')} loading={form.processing} />}
        >
            <form id="panel-backups-form" className="dash-card-row" onSubmit={save}>
                <div className="grid gap-4 sm:grid-cols-2">
                    <div className="flex flex-col gap-2">
                        <label htmlFor="panel-backups-frequency" className={fieldLabel}>
                            {trans('How often')}
                        </label>
                        <SelectMenu<'daily' | 'weekly'>
                            id="panel-backups-frequency"
                            value={form.data.frequency}
                            onValueChange={(v) => form.setData('frequency', v)}
                            options={frequencies}
                            className={select}
                        />
                        <InputError message={form.errors.frequency} />
                    </div>
                    {form.data.frequency === 'weekly' ? (
                        <div className="flex flex-col gap-2">
                            <label htmlFor="panel-backups-weekday" className={fieldLabel}>
                                {trans('Day')}
                            </label>
                            <SelectMenu<number>
                                id="panel-backups-weekday"
                                value={form.data.weekday}
                                onValueChange={(v) => form.setData('weekday', v)}
                                options={weekdays}
                                className={select}
                            />
                            <InputError message={form.errors.weekday} />
                        </div>
                    ) : null}
                    <div className="flex flex-col gap-2">
                        <label htmlFor="panel-backups-time" className={fieldLabel}>
                            {trans('At')}
                        </label>
                        <div className="dash-field">
                            <input id="panel-backups-time" value={form.data.time} onChange={(e) => form.setData('time', e.target.value)} type="time" name="time" required />
                        </div>
                        <InputError message={form.errors.time} />
                    </div>
                    <div className="flex flex-col gap-2">
                        <label htmlFor="panel-backups-keep" className={fieldLabel}>
                            {trans('Backups to keep')}
                        </label>
                        <div className="dash-field">
                            <input
                                id="panel-backups-keep"
                                value={form.data.keep}
                                onChange={(e) => form.setData('keep', asNumber(e.target.value))}
                                type="number"
                                name="keep"
                                min="1"
                                max="365"
                                required
                            />
                        </div>
                        <InputError message={form.errors.keep} />
                    </div>
                </div>
                <p className="text-[12.5px]/[18px] tracking-[-0.005em] text-fg-tertiary">{hint}</p>
            </form>
        </SettingsSection>
    );
}
