/** resources/js/components/deploy/ScanSummary.vue */
import { useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuOption } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { SolarCircleAlert as CircleAlert, SolarCircleCheck as CircleCheck } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import type { BuildMethod, RailpackHints } from './buildForm';
import { repositoryLabel } from './catalog';
import { linkButton } from './styles';
import TemplateLogo from './TemplateLogo';

export type ScanDetection = {
    detected: boolean;
    template: string | null;
    framework: string | null;
    type: string | null;
    repo: string;
    branch: string | null;
    commit: string | null;
    baseDir?: string | null;
    reasons: string[];
    php?: string | null;
    composeFile?: string | null;
    composePort?: number | null;
    port?: number | null;
    railpack?: RailpackHints | null;
    envExample?: {
        file: string;
        variables: { name: string; value: string }[];
    } | null;
    needsUpdate?: string | null;
    truncated?: boolean;
    upload?: { filename: string; files: number; expiresAt: string };
};

const row = 'flex min-h-11 items-center gap-2.5 border-t-[0.5px] border-[#ececec] px-3.5 py-2 first:border-t-0 dark:border-[#262626]';
const text = 'min-w-0 flex-1 text-[13px]/5 tracking-[-0.005em]';
const inline =
    'h-7 w-40 min-w-0 rounded-[6px] border-[0.5px] border-edge-field bg-surface-field px-2 font-ui-mono text-[12px]/5 text-fg-primary outline-none focus:border-edge-checkbox-hover';

export default function ScanSummary({
    importExample = false,
    onImportExampleChange,
    detection,
    method,
    setupName,
    icon = null,
    port,
    canDeployBuild,
    branchOptions = [],
    busy = false,
    composeFile = null,
    onRescan,
    onChangeBuild,
}: {
    importExample?: boolean;
    onImportExampleChange?: (value: boolean) => void;
    detection: ScanDetection;
    method: BuildMethod;
    /** The chosen setup's name, like Laravel. */
    setupName: string;
    icon?: string | null;
    port: string | number;
    canDeployBuild: boolean;
    /** A GitHub repository's branches; empty for other hosts. */
    branchOptions?: SelectMenuOption<string>[];
    busy?: boolean;
    composeFile?: string | null;
    onRescan?: (change: { branch?: string; folder?: string }) => void;
    onChangeBuild?: () => void;
}) {
    const what = (() => {
        const framework = detection.framework ?? setupName;
        if (detection.template === 'custom-dockerfile') {
            return trans('An app with a Dockerfile');
        }
        if (detection.template === 'compose-file') {
            return trans('An app with a Compose file');
        }
        if (!detection.detected) return trans('Code ServerOS doesn’t know yet');
        if (detection.type === 'API') return trans(':name API', { name: framework });
        if (detection.type === 'Static site') {
            return framework === 'Static site' ? trans('A static site') : trans(':name site', { name: framework });
        }

        return trans(':name app', { name: framework });
    })();

    const railpackLine = (() => {
        const hints = detection.railpack;
        if (!hints) return null;
        const language = [hints.language, hints.version].filter(Boolean).join(' ');

        return [language, hints.packageManager].filter(Boolean).join(', ') || null;
    })();

    const buildLine = (() => {
        switch (method) {
            case 'railpack':
                return railpackLine
                    ? trans('Builds with Railpack: :hints', {
                          hints: railpackLine,
                      })
                    : trans('Builds with Railpack, which works it out from the code');
            case 'dockerfile':
                return trans('Builds its Dockerfile');
            case 'compose':
                return trans('Runs its Compose file, :file', {
                    file: composeFile ?? 'compose.yaml',
                });
            case 'image':
                return trans('Runs a prebuilt image');
            default:
                return trans('Builds with ServerOS’s :name setup', {
                    name: setupName,
                });
        }
    })();

    const portLine = (() => {
        const value = port === '' || port === null ? null : Number(port);
        if (method === 'compose') {
            return value
                ? trans('Port :port, published by its Compose file', {
                      port: String(value),
                  })
                : trans('Its Compose file publishes no port, so it has no address');
        }
        if (method === 'dockerfile') {
            if (value && detection.port === value) {
                return trans('Port :port, from its Dockerfile', {
                    port: String(value),
                });
            }

            return value
                ? trans('Port :port', { port: String(value) })
                : canDeployBuild
                  ? trans('The port its Dockerfile exposes, or 80')
                  : trans('Port 80');
        }
        if (method === 'railpack') {
            return trans('Port :port, given to it as PORT', {
                port: String(value ?? 3000),
            });
        }

        return trans('Port :port, set by the :name setup', {
            port: String(value ?? ''),
            name: setupName,
        });
    })();

    const exampleCount = detection.envExample?.variables.length ?? 0;

    const commit = detection.commit?.slice(0, 7) ?? '';

    // Another branch or folder: looks at the repository again.
    const [editing, setEditing] = useState<'branch' | 'folder' | null>(null);
    const [branchInput, setBranchInput] = useState('');
    const [folderInput, setFolderInput] = useState('');
    const editInput = useRef<HTMLInputElement | null>(null);

    useWatch(`${detection.branch}\u0000${detection.baseDir}`, () => setEditing(null));

    function edit(which: 'branch' | 'folder'): void {
        setEditing(which);
        setBranchInput(detection.branch ?? '');
        setFolderInput(detection.baseDir ?? '');
        requestAnimationFrame(() => editInput.current?.focus());
    }

    function apply(): void {
        if (editing === 'branch') {
            const branch = branchInput.trim();
            if (branch && branch !== detection.branch) onRescan?.({ branch });
            else setEditing(null);
        } else if (editing === 'folder') {
            const folder = folderInput.trim().replace(/^\/+|\/+$/g, '');
            if (folder !== (detection.baseDir ?? '')) onRescan?.({ folder });
            else setEditing(null);
        }
    }

    function onEditKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
        if (event.key === 'Enter') {
            event.preventDefault();
            apply();
        } else if (event.key === 'Escape') {
            event.stopPropagation();
            event.preventDefault();
            setEditing(null);
        }
    }

    return (
        <section
            className="overflow-clip rounded-[10px] border-[0.5px] border-[#e2e2e2] bg-white shadow-[0_1px_2px_rgb(0_0_0/0.05)] dark:border-[#2a2a2a] dark:bg-[#1a1a1a] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_1px_1.5px_rgb(0_0_0/0.5)]"
            aria-label={trans('What ServerOS found')}
            aria-busy={busy || undefined}
        >
            {/* What it is */}
            <div className={row}>
                <span className="flex size-[26px] shrink-0 items-center justify-center rounded-[6px] bg-[#f2f2f2] shadow-[0_1px_1.5px_rgb(0_0_0/0.08)] dark:bg-[#262626] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_1px_1.5px_rgb(0_0_0/0.5)]">
                    <TemplateLogo icon={icon ?? 'code'} size={15} />
                </span>
                <span className={cn(text, 'font-medium text-fg-primary')}>
                    {what}
                    {detection.php ? <span className="font-normal text-fg-muted">{' · PHP ' + detection.php}</span> : null}
                </span>
                <span className="hidden max-w-[45%] truncate font-ui-mono text-[12px] text-fg-muted sm:block" title={detection.repo}>
                    {detection.upload ? detection.upload.filename : repositoryLabel(detection.repo)}
                </span>
            </div>

            {/* How it's built */}
            <div className={row}>
                <CircleCheck className="size-4 shrink-0 text-status-live" strokeWidth={2} aria-hidden="true" />
                <span className={cn(text, 'text-fg-secondary')}>{buildLine}</span>
                <button type="button" className={linkButton} onClick={() => onChangeBuild?.()}>
                    {trans('Change')}
                </button>
            </div>

            {/* Port */}
            <div className={row}>
                {method !== 'compose' || port ? (
                    <CircleCheck className="size-4 shrink-0 text-status-live" strokeWidth={2} aria-hidden="true" />
                ) : (
                    <CircleAlert className="size-4 shrink-0 text-status-pending" strokeWidth={2} aria-hidden="true" />
                )}
                <span className={cn(text, 'text-fg-secondary')}>{portLine}</span>
            </div>

            {/* Example settings */}
            {exampleCount ? (
                <div className={row}>
                    <CircleCheck className="size-4 shrink-0 text-status-live" strokeWidth={2} aria-hidden="true" />
                    {/* DashSwitch takes no id, so the label toggles it itself. */}
                    <label className={cn(text, 'cursor-pointer text-fg-secondary')} onClick={() => onImportExampleChange?.(!importExample)}>
                        {trans(':file has :count settings. Import them?', {
                            file: detection.envExample?.file ?? '.env.example',
                            count: String(exampleCount),
                        })}
                    </label>
                    <DashSwitch
                        value={importExample}
                        onValueChange={(on: boolean) => onImportExampleChange?.(on)}
                        size="sm"
                        label={trans('Import the example settings')}
                    />
                </div>
            ) : null}

            {/* Branch and commit */}
            <div className={row}>
                <FilledIcon name={detection.upload ? 'zip-fill' : 'branch-fill'} size={15} className="ml-px shrink-0 text-fg-muted" />
                {detection.upload ? (
                    <span className={cn(text, 'text-fg-secondary')}>
                        {trans(':count files, uploaded', {
                            count: String(detection.upload.files),
                        })}
                    </span>
                ) : editing === 'branch' ? (
                    <>
                        <span className={cn(text, 'text-fg-secondary')}>{trans('Branch or tag')}</span>
                        <input
                            ref={editInput}
                            value={branchInput}
                            onChange={(e) => setBranchInput(e.target.value)}
                            className={inline}
                            aria-label={trans('Branch or tag')}
                            autoComplete="off"
                            spellCheck="false"
                            onKeyDown={onEditKeyDown}
                        />
                        <DashButton size="sm" loading={busy} label={trans('Look again')} onClick={apply} />
                    </>
                ) : (
                    <>
                        <span className={cn(text, 'text-fg-secondary')}>
                            <span className="font-ui-mono text-[12.5px] text-fg-primary">{detection.branch ?? trans('default branch')}</span>
                            {commit ? <span className="font-ui-mono text-[12px] text-fg-muted">{' · ' + commit}</span> : null}
                        </span>
                        {branchOptions.length > 1 ? (
                            <SelectMenu<string>
                                value={detection.branch}
                                options={branchOptions}
                                disabled={busy}
                                align="end"
                                className="dash-field h-7! w-auto max-w-44 cursor-pointer gap-1.5 pr-2 text-[12.5px] outline-none"
                                aria-label={trans('Branch')}
                                onValueChange={(branch) => onRescan?.({ branch })}
                            />
                        ) : (
                            <button type="button" className={linkButton} disabled={busy} onClick={() => edit('branch')}>
                                {trans('Change')}
                            </button>
                        )}
                    </>
                )}
            </div>

            {/* Folder, for an app in a monorepo */}
            {!detection.upload ? (
                <div className={row}>
                    <FilledIcon name="folder-fill" size={15} className="ml-px shrink-0 text-fg-muted" />
                    {editing === 'folder' ? (
                        <>
                            <span className={cn(text, 'text-fg-secondary')}>{trans('Folder (empty for the whole repository)')}</span>
                            <input
                                ref={editInput}
                                value={folderInput}
                                onChange={(e) => setFolderInput(e.target.value)}
                                className={inline}
                                placeholder="apps/web"
                                aria-label={trans('Folder')}
                                autoComplete="off"
                                spellCheck="false"
                                onKeyDown={onEditKeyDown}
                            />
                            <DashButton size="sm" loading={busy} label={trans('Look again')} onClick={apply} />
                        </>
                    ) : (
                        <>
                            <span className={cn(text, 'text-fg-secondary')}>
                                {detection.baseDir ? (
                                    <>
                                        {trans('Folder') + ' '}
                                        <span className="font-ui-mono text-[12.5px] text-fg-primary">{detection.baseDir}</span>
                                    </>
                                ) : (
                                    trans('The whole repository')
                                )}
                            </span>
                            <button type="button" className={linkButton} disabled={busy} onClick={() => edit('folder')}>
                                {trans('Change')}
                            </button>
                        </>
                    )}
                </div>
            ) : null}

            {detection.reasons.length || detection.needsUpdate || detection.truncated ? (
                <div className="flex flex-col gap-1 border-t-[0.5px] border-[#ececec] bg-[#fafafa] px-3.5 py-2.5 text-[12px]/4 tracking-[-0.005em] text-fg-muted dark:border-[#262626] dark:bg-[#161616]">
                    {detection.needsUpdate ? <p className="text-status-pending">{detection.needsUpdate}</p> : null}
                    {detection.reasons.length ? <p>{detection.reasons.join(' ')}</p> : null}
                    {detection.truncated ? <p>{trans('It’s a big repository, so only its first 2,000 files were read.')}</p> : null}
                </div>
            ) : null}
        </section>
    );
}
