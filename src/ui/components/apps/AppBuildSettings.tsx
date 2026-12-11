/** resources/js/components/apps/AppBuildSettings.vue */
import { X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { AppDeploy, BuildMethod, BuildSettings, SettingsKey } from '@/ui/components/apps/appTypes';
import { fieldErrors, methodLabel, sendJson, shortSha } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashTray from '@/ui/components/dash/DashTray';
import DashUnitField from '@/ui/components/dash/DashUnitField';
import FieldSelect from '@/ui/components/machines/settings/FieldSelect';
import type { FieldOption } from '@/ui/components/machines/settings/FieldSelect';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useMediaQuery, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';

type Props = {
    deploy: AppDeploy;
    workspaceSlug: string;
    machineId: number;
    machineName: string;
    canManage: boolean;
    online: boolean;
    /** Set by the failure banner: the setting to bring into view. */
    focus: { key: SettingsKey | null; at: number } | null;
    onDeployed?: (jobId: string, deploy: AppDeploy) => void;
};

type Draft = {
    method: BuildMethod;
    dockerfile: string;
    target: string;
    composeFile: string;
    image: string;
    installCommand: string;
    buildCommand: string;
    startCommand: string;
    baseDir: string;
    port: string;
    healthEnabled: boolean;
    healthPath: string;
    healthAny: boolean;
    healthStatus: string;
    startPeriod: string;
    volumes: { name: string; path: string; read_only?: boolean }[];
    releaseCommand: string;
    postDeployCommand: string;
    submodules: boolean;
    lfs: boolean;
};

function draftOf(build: BuildSettings): Draft {
    return {
        method: build.method,
        dockerfile: build.dockerfile ?? '',
        target: build.target ?? '',
        composeFile: build.composeFile ?? '',
        image: build.image ?? '',
        installCommand: build.installCommand ?? '',
        buildCommand: build.buildCommand ?? '',
        startCommand: build.startCommand ?? '',
        baseDir: build.baseDir ?? '',
        port: build.port === null ? '' : String(build.port),
        healthEnabled: build.health.enabled,
        healthPath: build.health.path,
        healthAny: build.health.expectedStatus === 0,
        healthStatus: build.health.expectedStatus === 0 ? '200' : String(build.health.expectedStatus),
        startPeriod: String(build.health.startPeriodSecs),
        volumes: build.volumes.map((volume) => ({ ...volume })),
        releaseCommand: build.releaseCommand ?? '',
        postDeployCommand: build.postDeployCommand ?? '',
        submodules: build.submodules,
        lfs: build.lfs,
    };
}

function text(value: string): string | null {
    const trimmed = value.trim();

    return trimmed === '' ? null : trimmed;
}

/** A number when the text parses as one; otherwise the text, so the server's integer rule answers. */
function number(value: string): number | string | null {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const parsed = Number(trimmed);

    return Number.isNaN(parsed) ? trimmed : parsed;
}

/* The failure banner asks for a setting. */
const targets: Record<string, string> = {
    health: 'build-health',
    port: 'build-port',
    image: 'build-image',
    start_command: 'build-start',
    release_command: 'build-release',
    method: 'build-method',
};

const field = 'dash-field w-[320px] max-w-full';
const mono = 'font-ui-mono text-[12.5px]';
const group = 'pt-4 pb-1 text-[11px]/3.5 font-medium tracking-[0.08em] text-fg-muted uppercase first:pt-1';

export default function AppBuildSettings({ deploy, workspaceSlug, machineId, machineName, canManage, online, focus, onDeployed }: Props) {
    // On a phone, a row's control goes under its label.
    const narrow = useMediaQuery('(max-width: 639px)');

    const [draft, setDraft] = useState<Draft>(() => draftOf(deploy.build));
    const baseline = useRef(JSON.stringify(draftOf(deploy.build)));
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const [highlight, setHighlight] = useState<string | null>(null);

    function set<K extends keyof Draft>(key: K, value: Draft[K]): void {
        setDraft((current) => ({ ...current, [key]: value }));
    }

    // Keep the form on what the app has now, unless someone is editing it.
    useWatch(JSON.stringify(deploy.build), () => {
        const next = draftOf(deploy.build);
        if (JSON.stringify(draft) === baseline.current) {
            setDraft(next);
        }
        baseline.current = JSON.stringify(next);
    });

    /** What changed, as the build endpoint takes it (snake_case, only changed keys). */
    const changes = (() => {
        const now = draft;
        const was = draftOf(deploy.build);
        const out: Record<string, unknown> = {};
        const plain: [keyof Draft, string][] = [
            ['dockerfile', 'dockerfile'],
            ['target', 'target'],
            ['composeFile', 'compose_file'],
            ['image', 'image'],
            ['installCommand', 'install_command'],
            ['buildCommand', 'build_command'],
            ['startCommand', 'start_command'],
            ['baseDir', 'base_dir'],
            ['releaseCommand', 'release_command'],
            ['postDeployCommand', 'post_deploy_command'],
        ];
        if (now.method !== was.method) out.method = now.method;
        for (const [key, name] of plain) {
            const value = text(now[key] as string);
            if (value !== text(was[key] as string)) out[name] = value;
        }
        if (number(now.port) !== number(was.port)) out.port = number(now.port);
        const health = {
            enabled: now.healthEnabled,
            path: now.healthPath.trim() || '/',
            expected_status: now.healthAny ? 0 : number(now.healthStatus),
            start_period_secs: number(now.startPeriod) ?? 0,
        };
        const healthBefore = {
            enabled: was.healthEnabled,
            path: was.healthPath.trim() || '/',
            expected_status: was.healthAny ? 0 : number(was.healthStatus),
            start_period_secs: number(was.startPeriod) ?? 0,
        };
        if (JSON.stringify(health) !== JSON.stringify(healthBefore)) {
            out.health = now.healthEnabled ? health : { enabled: false };
        }
        const volumes = now.volumes
            .map((volume) => ({
                name: volume.name.trim(),
                path: volume.path.trim(),
                ...(volume.read_only ? { read_only: true } : {}),
            }))
            .filter((volume) => volume.name !== '' || volume.path !== '');
        if (JSON.stringify(volumes) !== JSON.stringify(was.volumes)) {
            out.volumes = volumes;
        }
        if (now.submodules !== was.submodules) out.submodules = now.submodules;
        if (now.lfs !== was.lfs) out.lfs = now.lfs;

        return out;
    })();

    const dirty = Object.keys(changes).length > 0;

    function discard(): void {
        setDraft(draftOf(deploy.build));
        setErrors({});
    }

    const method = draft.method;
    const isImage = deploy.source === 'image';
    const fromGit = deploy.source === 'git';
    const old = !deploy.canDeployBuild;
    const editable = canManage && !saving;
    const oldTitle = old ? (deploy.update ?? undefined) : undefined;

    const show = {
        dockerfile: method === 'dockerfile',
        target: method === 'dockerfile',
        composeFile: method === 'compose',
        image: method === 'image',
        railpack: method === 'railpack',
        baseDir: ['railpack', 'dockerfile', 'template'].includes(method),
        commands: method !== 'compose',
        repository: method !== 'image',
    };

    const methodOptions = ((): FieldOption<BuildMethod>[] => {
        if (isImage) {
            return [{ value: 'image', label: methodLabel('image') }];
        }
        const options: FieldOption<BuildMethod>[] = [
            {
                value: 'railpack',
                label: methodLabel('railpack'),
                hint: old ? trans('Needs a newer daemon') : trans('Works out how to build and start it from its files'),
                disabled: old,
            },
            {
                value: 'dockerfile',
                label: methodLabel('dockerfile'),
                hint: trans('Builds the Dockerfile in the repository'),
            },
            {
                value: 'compose',
                label: methodLabel('compose'),
                hint: trans('Runs the Compose file in the repository'),
            },
        ];
        if (deploy.build.method === 'template') {
            options.unshift({
                value: 'template',
                label: methodLabel('template'),
                hint: trans('Made for the framework ServerOS found'),
            });
        }

        return options;
    })();

    const healthOptions: FieldOption<string>[] = [
        {
            value: 'any',
            label: trans('Any answer'),
            hint: old ? trans('Needs a newer daemon') : trans('Anything below 500, a redirect or a login page too'),
            disabled: old,
        },
        {
            value: 'status',
            label: trans('A status code'),
            hint: trans('Only this HTTP status counts as healthy'),
        },
    ];

    const portHint = (() => {
        const detected = deploy.detectedPort;
        if (draft.port.trim() === '' && detected) {
            return trans('Empty uses the port the image exposes. That was :port last time.', { port: String(detected) });
        }
        if (method === 'compose') {
            return trans('The port the Compose file publishes, for the domain.');
        }

        if (draft.port.trim() === '' && method !== 'railpack') {
            return trans('Empty uses the port the image exposes, or 80. ServerOS sets PORT to it.');
        }

        return trans('The port the app listens on. ServerOS sets PORT to it.');
    })();

    const portPlaceholder = deploy.detectedPort ? String(deploy.detectedPort) : trans('Auto');

    const networkAddress = (() => {
        if (!deploy.build.network || method === 'compose') return null;
        const port = deploy.build.port ?? deploy.detectedPort;

        return port ? `${deploy.service}:${port}` : deploy.service;
    })();

    const [copied, setCopied] = useState(false);
    function copy(value: string): void {
        void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        });
    }

    /* Volumes */
    const [newVolume, setNewVolume] = useState({ name: '', path: '' });

    function addVolume(): void {
        const name = newVolume.name.trim();
        const path = newVolume.path.trim();
        if (!name || !path) return;
        set('volumes', [...draft.volumes, { name, path }]);
        setNewVolume({ name: '', path: '' });
    }

    function setVolume(index: number, key: 'name' | 'path', value: string): void {
        set(
            'volumes',
            draft.volumes.map((volume, at) => (at === index ? { ...volume, [key]: value } : volume)),
        );
    }

    function volumeError(index: number): string | null {
        return errors[`volumes.${index}.name`] ?? errors[`volumes.${index}.path`] ?? null;
    }

    /* Saving deploys again. */
    const what = (() => {
        const live = shortSha(deploy.liveCommit);
        const app = deploy.service;
        if (isImage) {
            return trans('Saving pulls :image again and starts :app with these settings. The live version keeps serving until the new one is healthy.', { image: deploy.build.image ?? '', app });
        }
        if (live) {
            return trans('Saving deploys :app again with these settings, on :sha, the version that’s live. It keeps serving until the new one is healthy.', { app, sha: live });
        }

        return trans('Saving deploys :app again with these settings.', { app });
    })();

    const errorSummary = Object.values(errors)[0] ?? null;

    async function save(): Promise<void> {
        if (!dirty || saving) return;
        setSaving(true);
        setErrors({});
        try {
            const answer = await sendJson(
                onWorkspace(
                    appsRoutes.build({
                        workspace: workspaceSlug,
                        machine: machineId,
                        service: deploy.service,
                    }),
                ).url,
                'PUT',
                changes,
            );
            if (answer.status === 422) {
                setErrors(fieldErrors(answer.body));

                return;
            }
            if (!answer.ok) {
                toast.error(describe(answer.status, answer.body));

                return;
            }
            const next = answer.body.deploy as AppDeploy;
            const fresh = draftOf(next.build);
            setDraft(fresh);
            baseline.current = JSON.stringify(fresh);
            if (typeof answer.body.jobId === 'string') {
                onDeployed?.(answer.body.jobId, next);
            } else {
                toast.info(trans('Nothing changed.'));
            }
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setSaving(false);
        }
    }

    const bringIntoView = useEffectEvent(() => {
        if (!focus) return;
        const key = focus.key ?? 'method';
        let id = targets[key] ?? 'build-method';
        if (key === 'start_command' && method !== 'railpack') {
            id = 'build-method';
        }
        if (key === 'release_command' && !show.commands) {
            id = 'build-method';
        }
        const element = document.getElementById(id);
        if (!element) return;
        element.scrollIntoView({ block: 'center', behavior: 'smooth' });
        setHighlight(id);
        window.setTimeout(() => {
            setHighlight((current) => (current === id ? null : current));
        }, 2400);
        const input = element instanceof HTMLInputElement ? element : element.querySelector<HTMLElement>('input, button');
        input?.focus({ preventScroll: true });
    });

    const focusAt = focus?.at;
    useEffect(() => {
        const t = setTimeout(() => bringIntoView(), 0);

        return () => clearTimeout(t);
    }, [focusAt]);

    function ring(id: string): string {
        return highlight === id ? 'rounded-[8px] outline-2 outline-offset-2 outline-(--ds-ring)' : '';
    }

    function input(id: string | undefined, key: keyof Draft, attrs: { placeholder?: string; className?: string; disabled?: boolean; inputMode?: 'numeric'; ariaLabel?: string } = {}) {
        return (
            <input
                id={id}
                value={draft[key] as string}
                onChange={(event) => set(key, event.target.value as never)}
                className={attrs.className ?? mono}
                placeholder={attrs.placeholder}
                spellCheck={attrs.inputMode ? undefined : false}
                inputMode={attrs.inputMode}
                aria-label={attrs.ariaLabel}
                autoComplete="off"
                disabled={attrs.disabled ?? !editable}
            />
        );
    }

    return (
        <div className="flex flex-col gap-3">
            <DashTray icon="settings-fill" title={trans('Build and run')} panelClass="px-[18px] pt-3 pb-1" meta={methodLabel(deploy.build.method)}>
                {deploy.update ? <p className="mb-2 rounded-[8px] border-[0.5px] border-edge-tray-panel bg-surface-well px-3 py-2 text-[12.5px]/[18px] text-fg-secondary">{deploy.update}</p> : null}

                <h3 className={group}>{trans('Build')}</h3>
                <SettingsRow
                    label={trans('Build method')}
                    hint={isImage ? trans('It runs a prebuilt image. To build code, deploy the repository as a new app.') : trans('Switching drops settings only the old method used.')}
                    error={errors.method}
                    stack={narrow}
                >
                    <div id="build-method" className={ring('build-method')}>
                        <FieldSelect value={draft.method} onValueChange={(value) => set('method', value)} options={methodOptions} label={trans('Build method')} disabled={!editable || isImage} />
                    </div>
                </SettingsRow>
                {show.image ? (
                    <SettingsRow label={trans('Image')} hint={trans('Like ghcr.io/you/app:1.4. Private ones use the workspace’s registry logins.')} labelFor="build-image" error={errors.image} stack={narrow}>
                        <div className={cn(field, ring('build-image'))}>{input('build-image', 'image')}</div>
                    </SettingsRow>
                ) : null}
                {show.dockerfile ? (
                    <SettingsRow label={trans('Dockerfile')} hint={trans('Its path in the repository.')} labelFor="build-dockerfile" error={errors.dockerfile} stack={narrow}>
                        <div className={field} title={oldTitle}>
                            {input('build-dockerfile', 'dockerfile', { placeholder: 'Dockerfile', disabled: !editable || old })}
                        </div>
                    </SettingsRow>
                ) : null}
                {show.target ? (
                    <SettingsRow label={trans('Build stage')} hint={trans('For a multi-stage Dockerfile. Empty builds the last stage.')} labelFor="build-target" error={errors.target} stack={narrow}>
                        <div className={field} title={oldTitle}>
                            {input('build-target', 'target', { className: cn(mono, 'placeholder:font-ui'), placeholder: trans('The last stage'), disabled: !editable || old })}
                        </div>
                    </SettingsRow>
                ) : null}
                {show.composeFile ? (
                    <SettingsRow label={trans('Compose file')} hint={trans('Its path in the repository.')} labelFor="build-compose" error={errors.compose_file} stack={narrow}>
                        <div className={field}>{input('build-compose', 'composeFile', { placeholder: 'compose.yaml' })}</div>
                    </SettingsRow>
                ) : null}
                {show.baseDir ? (
                    <SettingsRow label={trans('Folder')} hint={trans('Build from a folder of the repository, for a monorepo.')} labelFor="build-base" error={errors.base_dir} stack={narrow}>
                        <div className={field}>{input('build-base', 'baseDir', { className: cn(mono, 'placeholder:font-ui'), placeholder: trans('The repository’s root') })}</div>
                    </SettingsRow>
                ) : null}
                {show.railpack ? (
                    <>
                        <SettingsRow label={trans('Install command')} hint={trans('Empty lets Railpack work it out.')} labelFor="build-install" error={errors.install_command} stack={narrow}>
                            <div className={field}>{input('build-install', 'installCommand', { placeholder: 'npm ci' })}</div>
                        </SettingsRow>
                        <SettingsRow label={trans('Build command')} hint={trans('Empty lets Railpack work it out.')} labelFor="build-build" error={errors.build_command} stack={narrow}>
                            <div className={field}>{input('build-build', 'buildCommand', { placeholder: 'npm run build' })}</div>
                        </SettingsRow>
                        <SettingsRow label={trans('Start command')} hint={trans('What runs the app. Empty lets Railpack work it out.')} labelFor="build-start" error={errors.start_command} stack={narrow}>
                            <div className={cn(field, ring('build-start'))}>{input('build-start', 'startCommand', { placeholder: 'npm start' })}</div>
                        </SettingsRow>
                    </>
                ) : null}

                <h3 className={group}>{trans('Run')}</h3>
                <SettingsRow label={trans('Port')} hint={portHint} labelFor="build-port" error={errors.port} stack={narrow}>
                    <div className={cn('dash-field w-[120px]', ring('build-port'))}>{input('build-port', 'port', { inputMode: 'numeric', placeholder: portPlaceholder })}</div>
                </SettingsRow>
                {networkAddress ? (
                    <SettingsRow
                        label={trans('Address for other apps')}
                        hint={trans('Apps on :machine reach it by name on ServerOS’s network, without going through its domain.', { machine: machineName })}
                        stack={narrow}
                    >
                        <code className="font-ui-mono text-[12.5px]/5 text-fg-primary select-all">{networkAddress}</code>
                        <DashButton size="sm" label={copied ? trans('Copied') : trans('Copy')} onClick={() => copy(networkAddress)} />
                    </SettingsRow>
                ) : null}

                <h3 className={group}>{trans('Health check')}</h3>
                <SettingsRow
                    label={trans('Check it answers before switching over')}
                    hint={draft.healthEnabled ? trans('A new version only takes over once it answers. Until then the live one keeps serving.') : trans('Off: a new version takes over once its container keeps running.')}
                    error={errors['health.enabled'] ?? errors.health}
                >
                    <div id="build-health" className={ring('build-health')}>
                        <DashSwitch value={draft.healthEnabled} onValueChange={(value) => set('healthEnabled', value)} label={trans('Health check')} disabled={!editable} />
                    </div>
                </SettingsRow>
                {draft.healthEnabled ? (
                    <>
                        <SettingsRow label={trans('Path')} hint={trans('ServerOS asks for this page on the app’s port.')} labelFor="build-health-path" error={errors['health.path']} stack={narrow}>
                            <div className={field}>{input('build-health-path', 'healthPath', { placeholder: '/' })}</div>
                        </SettingsRow>
                        <SettingsRow label={trans('Healthy when it gets')} error={errors['health.expected_status']} stack={narrow}>
                            <FieldSelect
                                value={draft.healthAny ? 'any' : 'status'}
                                options={healthOptions}
                                label={trans('Healthy when it gets')}
                                width={160}
                                disabled={!editable}
                                onValueChange={(value) => set('healthAny', value === 'any')}
                            />
                            {!draft.healthAny ? <div className="dash-field w-[80px]">{input(undefined, 'healthStatus', { inputMode: 'numeric', ariaLabel: trans('Status code') })}</div> : null}
                        </SettingsRow>
                        <SettingsRow label={trans('Time to start')} hint={trans('Seconds a new version gets to boot before failed checks count.')} labelFor="build-health-start" error={errors['health.start_period_secs']} stack={narrow}>
                            <DashUnitField
                                id="build-health-start"
                                value={draft.startPeriod}
                                onValueChange={(value) => set('startPeriod', value === null || value === undefined ? '' : String(value))}
                                unit={trans('seconds')}
                                inputClass={mono}
                                title={oldTitle}
                                inputMode="numeric"
                                disabled={!editable || old}
                            />
                        </SettingsRow>
                    </>
                ) : null}

                {show.commands ? (
                    <>
                        <h3 className={group}>{trans('Data')}</h3>
                        <SettingsRow label={trans('Volumes')} hint={trans('Folders whose data is kept between deploys, like uploads or a SQLite file.')} error={errors.volumes} stack>
                            <div className="flex w-full flex-col gap-1.5" title={oldTitle}>
                                {draft.volumes.map((volume, index) => (
                                    <div key={index} className="flex flex-col gap-1">
                                        <div className="flex items-center gap-2">
                                            <div className="dash-field w-[180px]">
                                                <input
                                                    value={volume.name}
                                                    onChange={(event) => setVolume(index, 'name', event.target.value)}
                                                    className={mono}
                                                    aria-label={trans('Volume name')}
                                                    spellCheck={false}
                                                    autoComplete="off"
                                                    disabled={!editable || old}
                                                />
                                            </div>
                                            <span className="text-fg-faint" aria-hidden="true">
                                                →
                                            </span>
                                            <div className="dash-field min-w-0 flex-1">
                                                <input
                                                    value={volume.path}
                                                    onChange={(event) => setVolume(index, 'path', event.target.value)}
                                                    className={mono}
                                                    aria-label={trans('Folder in the container')}
                                                    spellCheck={false}
                                                    autoComplete="off"
                                                    disabled={!editable || old}
                                                />
                                            </div>
                                            <button
                                                type="button"
                                                className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:opacity-50"
                                                aria-label={trans('Remove :name', {
                                                    name: volume.name,
                                                })}
                                                disabled={!editable}
                                                onClick={() =>
                                                    set(
                                                        'volumes',
                                                        draft.volumes.filter((_, at) => at !== index),
                                                    )
                                                }
                                            >
                                                <X className="size-3.5" strokeWidth={1.75} />
                                            </button>
                                        </div>
                                        {volumeError(index) ? <p className="text-[12px]/4 text-status-down">{volumeError(index)}</p> : null}
                                    </div>
                                ))}
                                {canManage && draft.volumes.length < 20 ? (
                                    <form
                                        className="flex items-center gap-2"
                                        onSubmit={(event) => {
                                            event.preventDefault();
                                            addVolume();
                                        }}
                                    >
                                        <div className="dash-field w-[180px]">
                                            <input
                                                value={newVolume.name}
                                                onChange={(event) => setNewVolume({ ...newVolume, name: event.target.value })}
                                                className={mono}
                                                placeholder="data"
                                                aria-label={trans('Volume name')}
                                                spellCheck={false}
                                                autoComplete="off"
                                                disabled={!editable || old}
                                            />
                                        </div>
                                        <span className="text-fg-faint" aria-hidden="true">
                                            →
                                        </span>
                                        <div className="dash-field min-w-0 flex-1">
                                            <input
                                                value={newVolume.path}
                                                onChange={(event) => setNewVolume({ ...newVolume, path: event.target.value })}
                                                className={mono}
                                                placeholder="/app/storage"
                                                aria-label={trans('Folder in the container')}
                                                spellCheck={false}
                                                autoComplete="off"
                                                disabled={!editable || old}
                                            />
                                        </div>
                                        <DashButton size="sm" type="submit" label={trans('Add')} disabled={!editable || old || !newVolume.name.trim() || !newVolume.path.trim()} />
                                    </form>
                                ) : null}
                                <p className="text-[12px]/4 text-fg-muted">{trans('Docker keeps each one as serveros-:app-<name>. Removing one here doesn’t delete its data.', { app: deploy.service })}</p>
                            </div>
                        </SettingsRow>

                        <h3 className={group}>{trans('Commands')}</h3>
                        <SettingsRow
                            label={trans('Before it serves')}
                            hint={trans('Runs once in the new version before it takes over, like migrations. If it fails, the deploy stops and the live version keeps serving.')}
                            labelFor="build-release"
                            error={errors.release_command}
                            stack={narrow}
                        >
                            <div className={cn(field, ring('build-release'))} title={oldTitle}>
                                {input('build-release', 'releaseCommand', { placeholder: 'php artisan migrate --force', disabled: !editable || old })}
                            </div>
                        </SettingsRow>
                        <SettingsRow
                            label={trans('After it’s live')}
                            hint={trans('Runs in the new container once it serves. If it fails, the log says so and the deploy still counts.')}
                            labelFor="build-post"
                            error={errors.post_deploy_command}
                            stack={narrow}
                        >
                            <div className={field} title={oldTitle}>
                                {input('build-post', 'postDeployCommand', { placeholder: 'php artisan optimize', disabled: !editable || old })}
                            </div>
                        </SettingsRow>
                    </>
                ) : null}

                {show.repository && fromGit ? (
                    <>
                        <h3 className={group}>{trans('Repository')}</h3>
                        <SettingsRow label={trans('Submodules')} hint={trans('Fetch the repository’s submodules too.')} error={errors.submodules}>
                            <DashSwitch value={draft.submodules} onValueChange={(value) => set('submodules', value)} label={trans('Submodules')} disabled={!editable || old} />
                        </SettingsRow>
                        <SettingsRow label={trans('Git LFS files')} hint={trans('Fetch large files kept with Git LFS.')} error={errors.lfs}>
                            <DashSwitch value={draft.lfs} onValueChange={(value) => set('lfs', value)} label={trans('Git LFS files')} disabled={!editable || old} />
                        </SettingsRow>
                    </>
                ) : null}
            </DashTray>
            {dirty && canManage ? (
                <div className="dash-card sticky bottom-4 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 px-[18px] py-3 shadow-lg">
                    <p className="min-w-0 flex-1 text-[12.5px]/[18px] text-fg-secondary">
                        {errorSummary ? (
                            <span className="block text-status-down" role="alert">
                                {errorSummary}
                            </span>
                        ) : (
                            what
                        )}
                    </p>
                    <DashButton size="sm" label={trans('Discard')} disabled={saving} onClick={discard} />
                    <DashButton
                        size="sm"
                        variant="primary"
                        label={trans('Save and deploy')}
                        loading={saving}
                        disabled={!online || deploy.deploying !== null}
                        title={deploy.deploying ? trans('Wait for the deploy that’s running to finish.') : !online ? trans('The machine is offline.') : undefined}
                        onClick={() => void save()}
                    />
                </div>
            ) : null}
        </div>
    );
}
