/** resources/js/components/deploy/BuildFields.vue */
import { X } from 'lucide-react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashUnitField from '@/ui/components/dash/DashUnitField';
import FilterPills from '@/ui/components/dash/FilterPills';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuGroup, SelectMenuOption } from '@/ui/components/ui/select';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { volumeRow } from './buildForm';
import type { BuildForm, BuildMethod, HealthForm, RailpackHints, VolumeRow } from './buildForm';
import { error as errorClass, field, hint, iconButton, label, select } from './styles';
import TrimmedInput from './TrimmedInput';

/** Vue's v-model.number: a number when it reads as one, else the text as typed. */
function numberish(value: unknown): number | string {
    if (typeof value !== 'string') return value as number;
    const parsed = Number.parseFloat(value);

    return Number.isNaN(parsed) ? value : parsed;
}

export default function BuildFields({
    build,
    onBuildChange,
    port,
    onPortChange,
    setup = '',
    onSetupChange,
    method,
    setupOptions = [],
    canDeployBuild,
    machineName,
    web,
    portEditable,
    portPlaceholder = '',
    portNote = null,
    upload = false,
    railpack = null,
    errors = {},
}: {
    build: BuildForm;
    onBuildChange: (build: BuildForm) => void;
    port: string | number;
    onPortChange: (port: string | number) => void;
    setup?: string;
    onSetupChange?: (setup: string) => void;
    method: BuildMethod;
    /** What it can be built with; empty hides the choice. */
    setupOptions?: (SelectMenuOption<string> | SelectMenuGroup<string>)[];
    canDeployBuild: boolean;
    machineName: string;
    web: boolean;
    portEditable: boolean;
    portPlaceholder?: string;
    portNote?: string | null;
    upload?: boolean;
    railpack?: RailpackHints | null;
    errors?: Record<string, string>;
}) {
    function errorFor(...keys: string[]): string | undefined {
        for (const key of keys) {
            if (errors[key]) return errors[key];
        }

        return undefined;
    }

    function set<K extends keyof BuildForm>(key: K, value: BuildForm[K]): void {
        onBuildChange({ ...build, [key]: value });
    }

    function setHealth(change: Partial<HealthForm>): void {
        onBuildChange({ ...build, health: { ...build.health, ...change } });
    }

    function setVolume(id: number, change: Partial<VolumeRow>): void {
        set(
            'volumes',
            build.volumes.map((volume) => (volume.id === id ? { ...volume, ...change } : volume)),
        );
    }

    const volumeErrors = Object.entries(errors)
        .filter(([key]) => key.startsWith('build.volumes'))
        .map(([, message]) => message);

    const passOn: 'any' | 'status' = build.health.any ? 'any' : 'status';

    const startPlaceholder = railpack?.startCommand ? railpack.startCommand : '';

    const railpackError = errorFor('build.install_command', 'build.build_command', 'build.start_command');
    const healthError = errorFor('health_path', 'build.health.path', 'build.health.expected_status', 'build.health.start_period_secs');

    return (
        <div className="flex flex-col gap-5">
            {!canDeployBuild ? (
                <p className={hint}>
                    {trans(
                        'Update the ServerOS daemon on :machine for Railpack, volumes, release commands and finer health checks. It updates itself, or run “sudo serverosd update” on it.',
                        { machine: machineName },
                    )}
                </p>
            ) : null}

            {setupOptions.length ? (
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="deploy-build-with" className={label}>
                        {trans('Build with')}
                    </label>
                    <SelectMenu<string> id="deploy-build-with" value={setup} onValueChange={(value) => onSetupChange?.(value)} options={setupOptions} className={select} />
                    {errorFor('template', 'build.method') ? <p className={errorClass}>{errorFor('template', 'build.method')}</p> : null}
                </div>
            ) : null}

            {/* Railpack: replace the commands it works out */}
            {method === 'railpack' && canDeployBuild ? (
                <div className="grid gap-4 sm:grid-cols-3">
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="deploy-install" className={label}>
                            {trans('Install command')}
                        </label>
                        <div className={field}>
                            <input
                                id="deploy-install"
                                value={build.install}
                                onChange={(e) => set('install', e.target.value)}
                                className="font-ui-mono"
                                placeholder={trans('Worked out')}
                                autoComplete="off"
                                spellCheck="false"
                            />
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="deploy-build-command" className={label}>
                            {trans('Build command')}
                        </label>
                        <div className={field}>
                            <input
                                id="deploy-build-command"
                                value={build.build}
                                onChange={(e) => set('build', e.target.value)}
                                className="font-ui-mono"
                                placeholder={trans('Worked out')}
                                autoComplete="off"
                                spellCheck="false"
                            />
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="deploy-start" className={label}>
                            {trans('Start command')}
                        </label>
                        <div className={field}>
                            <input
                                id="deploy-start"
                                value={build.start}
                                onChange={(e) => set('start', e.target.value)}
                                className="font-ui-mono"
                                placeholder={startPlaceholder || trans('Worked out')}
                                autoComplete="off"
                                spellCheck="false"
                            />
                        </div>
                    </div>
                    {railpackError ? <p className={cn(errorClass, 'sm:col-span-3')}>{railpackError}</p> : null}
                    <p className={cn(hint, '-mt-2 sm:col-span-3')}>{trans('Leave them empty and Railpack works them out from your code.')}</p>
                </div>
            ) : null}

            {/* Dockerfile: which one, and which stage */}
            {method === 'dockerfile' ? (
                <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="deploy-dockerfile" className={label}>
                            {trans('Dockerfile')}
                        </label>
                        <div className={field}>
                            <TrimmedInput
                                id="deploy-dockerfile"
                                value={build.dockerfile}
                                onValueChange={(value) => set('dockerfile', value)}
                                className="font-ui-mono"
                                placeholder="Dockerfile"
                                disabled={!canDeployBuild}
                                autoComplete="off"
                                spellCheck="false"
                            />
                        </div>
                        {errorFor('build.dockerfile') ? (
                            <p className={errorClass}>{errorFor('build.dockerfile')}</p>
                        ) : (
                            <p className={hint}>{trans('Its path in the repository.')}</p>
                        )}
                    </div>
                    {canDeployBuild ? (
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="deploy-target" className={label}>
                                {trans('Build stage')}
                                <span className="font-normal text-fg-faint">{' ' + trans('(optional)')}</span>
                            </label>
                            <div className={field}>
                                <TrimmedInput
                                    id="deploy-target"
                                    value={build.target}
                                    onValueChange={(value) => set('target', value)}
                                    className="font-ui-mono"
                                    placeholder="production"
                                    autoComplete="off"
                                    spellCheck="false"
                                />
                            </div>
                            {errorFor('build.target') ? <p className={errorClass}>{errorFor('build.target')}</p> : null}
                        </div>
                    ) : null}
                </div>
            ) : null}

            {/* Port */}
            <div className="flex flex-col gap-1.5">
                <label htmlFor="deploy-port" className={label}>
                    {method === 'compose' ? trans('Port it publishes on this machine') : trans('Port your app listens on')}
                </label>
                {portEditable ? (
                    <div className={cn(field, 'max-w-[200px]')}>
                        <input
                            id="deploy-port"
                            value={port}
                            onChange={(e) => onPortChange(numberish(e.target.value))}
                            type="number"
                            min="1"
                            max="65535"
                            className="tabular-nums"
                            placeholder={portPlaceholder}
                        />
                    </div>
                ) : (
                    <div className="dash-field max-w-[200px] bg-surface-field-readonly text-fg-secondary tabular-nums">{port}</div>
                )}
                {errorFor('port', 'build.port') ? (
                    <p className={errorClass}>{errorFor('port', 'build.port')}</p>
                ) : portNote ? (
                    <p className={hint}>{portNote}</p>
                ) : null}
            </div>

            {/* Health check */}
            {web ? (
                <div className="flex flex-col gap-3">
                    <div className="flex items-start gap-2.5">
                        {canDeployBuild ? (
                            <DashSwitch
                                value={build.health.enabled}
                                onValueChange={(on: boolean) => setHealth({ enabled: on })}
                                size="sm"
                                className="mt-0.5"
                                label={trans('Health check')}
                            />
                        ) : null}
                        <div className="flex min-w-0 flex-col gap-0.5">
                            <span className={label}>{trans('Health check')}</span>
                            <span className={hint}>
                                {build.health.enabled
                                    ? trans('A new version only goes live once it answers here. Until then the old one keeps serving.')
                                    : trans('Off: a new version goes live once its container keeps running.')}
                            </span>
                        </div>
                    </div>
                    {build.health.enabled ? (
                        <div className={cn('grid gap-4', canDeployBuild && 'sm:grid-cols-[1fr_auto_120px]')}>
                            <div className="flex flex-col gap-1.5">
                                <label htmlFor="deploy-health" className={label}>
                                    {trans('Path')}
                                </label>
                                <div className={field}>
                                    <TrimmedInput
                                        id="deploy-health"
                                        value={build.health.path}
                                        onValueChange={(value) => setHealth({ path: value })}
                                        className="font-ui-mono"
                                        placeholder="/"
                                        autoComplete="off"
                                        spellCheck="false"
                                    />
                                </div>
                            </div>
                            {canDeployBuild ? (
                                <div className="flex flex-col gap-1.5">
                                    <span className={label}>{trans('Passes on')}</span>
                                    <div className="flex items-center gap-2">
                                        <FilterPills<'any' | 'status'>
                                            value={passOn}
                                            onValueChange={(value) => setHealth({ any: value === 'any' })}
                                            label={trans('Passes on')}
                                            options={[
                                                { value: 'any', label: trans('Any answer') },
                                                { value: 'status', label: trans('A status') },
                                            ]}
                                        />
                                        {!build.health.any ? (
                                            <div className={cn(field, 'w-[72px]!')}>
                                                <input
                                                    value={build.health.status}
                                                    onChange={(e) =>
                                                        setHealth({
                                                            status: numberish(e.target.value) as HealthForm['status'],
                                                        })
                                                    }
                                                    type="number"
                                                    min="100"
                                                    max="599"
                                                    className="tabular-nums"
                                                    aria-label={trans('Status')}
                                                />
                                            </div>
                                        ) : null}
                                    </div>
                                </div>
                            ) : null}
                            {canDeployBuild ? (
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="deploy-start-period" className={label}>
                                        {trans('Time to boot')}
                                    </label>
                                    <DashUnitField
                                        id="deploy-start-period"
                                        value={build.health.startPeriod}
                                        onValueChange={(value: string | number | null | undefined) =>
                                            setHealth({
                                                startPeriod: numberish(value ?? '') as HealthForm['startPeriod'],
                                            })
                                        }
                                        unit={trans('seconds')}
                                        type="number"
                                        min="0"
                                        max="900"
                                    />
                                </div>
                            ) : null}
                            {healthError ? (
                                <p className={cn(errorClass, 'sm:col-span-3')}>{healthError}</p>
                            ) : canDeployBuild ? (
                                <p className={cn(hint, 'sm:col-span-3')}>
                                    {build.health.any
                                        ? trans('Any answer below 500 passes, so a login page or a redirect counts.')
                                        : trans('Only that status passes.')}
                                </p>
                            ) : null}
                        </div>
                    ) : null}
                </div>
            ) : null}

            {canDeployBuild && method !== 'compose' ? (
                <>
                    {/* Volumes */}
                    <div className="flex flex-col gap-2">
                        <span className={label}>{trans('Volumes')}</span>
                        {build.volumes.length ? (
                            <ul className="flex flex-col gap-2">
                                {build.volumes.map((volume, index) => (
                                    <li key={volume.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-center gap-2">
                                        <div className={field}>
                                            <TrimmedInput
                                                value={volume.name}
                                                onValueChange={(value) => setVolume(volume.id, { name: value })}
                                                className="font-ui-mono"
                                                placeholder="data"
                                                aria-label={trans('Volume name')}
                                                autoComplete="off"
                                                spellCheck="false"
                                            />
                                        </div>
                                        <div className={field}>
                                            <TrimmedInput
                                                value={volume.path}
                                                onValueChange={(value) => setVolume(volume.id, { path: value })}
                                                className="font-ui-mono"
                                                placeholder="/app/storage"
                                                aria-label={trans('Folder in the container')}
                                                autoComplete="off"
                                                spellCheck="false"
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            className={iconButton}
                                            aria-label={trans('Remove this volume')}
                                            onClick={() =>
                                                set(
                                                    'volumes',
                                                    build.volumes.filter((_, i) => i !== index),
                                                )
                                            }
                                        >
                                            <X className="size-3.5" strokeWidth={1.75} />
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                        {volumeErrors.map((message) => (
                            <p key={message} className={errorClass}>
                                {message}
                            </p>
                        ))}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <DashButton size="sm" icon="plus" label={trans('Add a volume')} onClick={() => set('volumes', [...build.volumes, volumeRow()])} />
                            <span className={hint}>
                                {method === 'dockerfile'
                                    ? trans('Kept between deploys, as are the folders its Dockerfile names with VOLUME.')
                                    : trans('Kept between deploys.')}
                            </span>
                        </div>
                    </div>

                    {/* Commands */}
                    <div className="grid gap-4 sm:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="deploy-release" className={label}>
                                {trans('Before it goes live')}
                            </label>
                            <div className={field}>
                                <input
                                    id="deploy-release"
                                    value={build.release}
                                    onChange={(e) => set('release', e.target.value)}
                                    className="font-ui-mono placeholder:font-ui"
                                    placeholder={trans('Like a database migration')}
                                    autoComplete="off"
                                    spellCheck="false"
                                />
                            </div>
                            {errorFor('build.release_command') ? (
                                <p className={errorClass}>{errorFor('build.release_command')}</p>
                            ) : (
                                <p className={hint}>{trans('Runs once in the new version, migrations say. If it fails, the old version keeps serving.')}</p>
                            )}
                        </div>
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="deploy-post" className={label}>
                                {trans('After it goes live')}
                            </label>
                            <div className={field}>
                                <input
                                    id="deploy-post"
                                    value={build.postDeploy}
                                    onChange={(e) => set('postDeploy', e.target.value)}
                                    className="font-ui-mono placeholder:font-ui"
                                    placeholder={trans('Like clearing a cache')}
                                    autoComplete="off"
                                    spellCheck="false"
                                />
                            </div>
                            {errorFor('build.post_deploy_command') ? (
                                <p className={errorClass}>{errorFor('build.post_deploy_command')}</p>
                            ) : (
                                <p className={hint}>{trans('Runs in the new container once it serves. If it fails, the log says so.')}</p>
                            )}
                        </div>
                    </div>

                    {/* Git */}
                    {method !== 'image' && !upload ? (
                        <div className="flex flex-wrap gap-x-6 gap-y-2">
                            <label className="flex cursor-pointer items-center gap-2 text-[13px]/5 text-fg-secondary select-none">
                                <DashCheckbox value={build.submodules} onValueChange={(on) => set('submodules', on)} label={trans('Fetch submodules')} />
                                {trans('Fetch submodules')}
                            </label>
                            <label className="flex cursor-pointer items-center gap-2 text-[13px]/5 text-fg-secondary select-none">
                                <DashCheckbox value={build.lfs} onValueChange={(on) => set('lfs', on)} label={trans('Fetch Git LFS files')} />
                                {trans('Fetch Git LFS files')}
                            </label>
                        </div>
                    ) : null}
                </>
            ) : null}
        </div>
    );
}
