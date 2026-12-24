/** resources/js/components/machines/PolicySwitches.vue */
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuOption } from '@/ui/components/ui/select';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { useSelfHosted } from '@/ui/composables/useSelfHosted';
import { trans } from '@/ui/lib/i18n';
import type { IpMasking, PolicySettings, UpdateMode } from '@/ui/lib/machinePolicies';
import { cn } from '@/ui/lib/utils';

type Props = {
    disabled?: boolean;
    releases?: string[];
    /** v-model (required). */
    value: PolicySettings;
    onValueChange: (value: PolicySettings) => void;
};

const maskings: { key: IpMasking; label: string }[] = [
    { key: 'off', label: 'As they are' },
    { key: 'partial', label: 'Partly hidden' },
    { key: 'hash', label: 'Coded' },
];

const row = 'flex items-center gap-4 px-3.5 py-3';
const title = 'text-[14px]/5 font-medium text-(--ds-text)';
const body = 'text-[13px]/4.5 text-(--ds-text-muted)';
const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function PolicySwitches({ disabled, releases, value: settings, onValueChange }: Props) {
    const selfHosted = useSelfHosted();

    function set<K extends keyof PolicySettings>(key: K, value: PolicySettings[K]): void {
        onValueChange({ ...settings, [key]: value });
    }

    const updateModes: { key: UpdateMode; label: string }[] = [
        { key: 'automatic', label: 'Automatic' },
        { key: 'approve', label: 'Ask first' },
        ...(releases?.length ? [{ key: 'pinned' as const, label: 'Stay on one' }] : []),
    ];

    const releaseOptions: SelectMenuOption<string>[] = (releases ?? []).map((release, index) => ({
        value: release,
        label: index === 0 ? trans(':version (newest)', { version: release }) : release,
    }));

    function setUpdates(mode: UpdateMode): void {
        onValueChange({
            ...settings,
            updates: mode,
            pinned_version: mode === 'pinned' ? (settings.pinned_version ?? releases?.[0] ?? null) : null,
        });
    }

    return (
        <div className="divide-y divide-(--ds-divider) overflow-hidden rounded-[10px] border border-(--ds-border) bg-(--ds-panel)">
            <div className={row}>
                <div className="flex grow flex-col">
                    <span className={title}>{trans('Find what’s running')}</span>
                    <span className={body}>{trans('Reads services and ports when it connects, then every hour. Nothing restarts.')}</span>
                </div>
                <ToggleSwitch value={settings.discovery} label={trans('Find what’s running')} disabled={disabled} onValueChange={(v) => set('discovery', v)} />
            </div>

            <div className={row}>
                <div className="flex grow flex-col">
                    <span className={title}>{trans('Health and uptime')}</span>
                    <span className={body}>{trans('CPU, memory, disk and network. It’s how ServerOS knows the server is up.')}</span>
                </div>
                <span className="shrink-0 text-[12.5px]/4 font-medium whitespace-nowrap text-(--ds-text-faint)">{trans('Always on')}</span>
            </div>

            <div className="flex flex-col gap-2.5 px-3.5 py-3">
                <div className="flex items-center gap-4">
                    <div className="flex grow flex-col">
                        <span className={title}>{trans('Collect logs')}</span>
                        <span className={body}>
                            {selfHosted ? trans('Searchable service logs, kept as long as this install keeps them.') : trans('Searchable service logs, kept for your plan’s days.')}
                        </span>
                    </div>
                    <ToggleSwitch value={settings.logs} label={trans('Collect logs')} disabled={disabled} onValueChange={(v) => set('logs', v)} />
                </div>
                {settings.logs ? (
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                        <span className="text-[13px]/4.5 text-(--ds-text-secondary)">{trans('IP addresses in them')}</span>
                        <div className="ds-segments ds-segments--sm" role="group" aria-label={trans('IP addresses in them')}>
                            {maskings.map((option) => (
                                <button
                                    key={option.key}
                                    type="button"
                                    className={cn('cursor-pointer', focusRing)}
                                    disabled={disabled}
                                    aria-pressed={settings.log_ip_masking === option.key}
                                    onClick={() => set('log_ip_masking', option.key)}
                                >
                                    {trans(option.label)}
                                </button>
                            ))}
                        </div>
                    </div>
                ) : null}
            </div>

            <div className={row}>
                <div className="flex grow flex-col">
                    <span className={title}>{trans('Security checks')}</span>
                    <span className={body}>{trans('SSH settings, failed sign-ins and security updates.')}</span>
                </div>
                <ToggleSwitch value={settings.security_watch} label={trans('Security checks')} disabled={disabled} onValueChange={(v) => set('security_watch', v)} />
            </div>

            <div className={row}>
                <div className="flex grow flex-col">
                    <span className={title}>{trans('Error reports')}</span>
                    <span className={body}>
                        {trans('When the daemon crashes or hits an error, it tells us so we can fix it. Secrets, hostnames and IPs are removed first.')}
                    </span>
                </div>
                <ToggleSwitch value={settings.error_reports} label={trans('Error reports')} disabled={disabled} onValueChange={(v) => set('error_reports', v)} />
            </div>

            <div className={row}>
                <div className="flex grow flex-col">
                    <span className={title}>{trans('Add new services to status pages')}</span>
                    <span className={body}>
                        {settings.status_page_new ? trans('A new status page shows services as they’re found.') : trans('Off: a status page shows only what you pick.')}
                    </span>
                </div>
                <ToggleSwitch value={settings.status_page_new} label={trans('Add new services to status pages')} disabled={disabled} onValueChange={(v) => set('status_page_new', v)} />
            </div>

            <div className={row}>
                <div className="flex grow flex-col">
                    <span className={title}>{trans('Docker clean-up')}</span>
                    <span className={body}>
                        {settings.docker_cleanup
                            ? trans('People can remove unused images, volumes and build cache from the machine’s page.')
                            : trans('Off: clean-up is refused, so images no container uses stay.')}
                    </span>
                </div>
                <ToggleSwitch value={settings.docker_cleanup} label={trans('Docker clean-up')} disabled={disabled} onValueChange={(v) => set('docker_cleanup', v)} />
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-3">
                <div className="flex min-w-48 grow basis-0 flex-col">
                    <span className={title}>{trans('Daemon updates')}</span>
                    <span className={body}>
                        {settings.updates === 'pinned'
                            ? trans('Stays on this release, even when a newer one is out.')
                            : settings.updates === 'approve'
                              ? trans('Nothing installs until you approve it.')
                              : trans('Installs new releases on its own.')}
                    </span>
                </div>
                <div className="ds-segments ds-segments--sm shrink-0" role="group" aria-label={trans('Daemon updates')}>
                    {updateModes.map((option) => (
                        <button
                            key={option.key}
                            type="button"
                            className={cn('cursor-pointer', focusRing)}
                            disabled={disabled}
                            aria-pressed={settings.updates === option.key}
                            onClick={() => setUpdates(option.key)}
                        >
                            {trans(option.label)}
                        </button>
                    ))}
                </div>
                {settings.updates === 'pinned' && releases?.length ? (
                    <SelectMenu<string>
                        value={settings.pinned_version ?? null}
                        options={releaseOptions}
                        className="ds-raised-button h-8 w-full text-[13px]"
                        aria-label={trans('Release to stay on')}
                        disabled={disabled}
                        onValueChange={(v) => set('pinned_version', v)}
                    />
                ) : null}
            </div>
        </div>
    );
}
