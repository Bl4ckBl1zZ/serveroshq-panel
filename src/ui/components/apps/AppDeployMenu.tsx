/** resources/js/components/apps/AppDeployMenu.vue */
import { Plus } from 'lucide-react';
import { useImperativeHandle, useRef, useState } from 'react';
import type { Ref } from 'react';
import type { AppDeploy, RedeployBody } from '@/ui/components/apps/appTypes';
import { redeployApp, shortSha } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { useZipUpload } from '@/ui/composables/useZipUpload';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';
import { store as versionsStore } from '@/ui/routes/workspace/apps/versions';

export type AppDeployMenuHandle = { upload: (file: File | undefined) => Promise<void> };

type Props = {
    deploy: AppDeploy;
    workspaceSlug: string;
    machineId: number;
    online: boolean;
    hasPlan: boolean;
    /** The deploy settings dialog (snapshots, database) is there to open. */
    hasSettings: boolean;
    onDeployed?: (jobId: string, deploy: AppDeploy | null) => void;
    onSettings?: () => void;
    ref?: Ref<AppDeployMenuHandle>;
};

const hint = 'text-[12px]/4 text-fg-muted';

export default function AppDeployMenu({ deploy, workspaceSlug, machineId, online, hasPlan, hasSettings, onDeployed, onSettings, ref }: Props) {
    const args = {
        workspace: workspaceSlug,
        machine: machineId,
        service: deploy.service,
    };

    const zip = useZipUpload();
    const zipInput = useRef<HTMLInputElement>(null);
    const [commitOpen, setCommitOpen] = useState(false);
    const [commitRef, setCommitRef] = useState('');
    const [commitError, setCommitError] = useState<string | null>(null);
    const [sending, setSendingState] = useState<string | null>(null);
    const sendingNow = useRef<string | null>(null);
    const setSending = (value: string | null) => {
        sendingNow.current = value;
        setSendingState(value);
    };
    const busy = sending !== null || zip.uploading || deploy.deploying !== null;
    const blocked = !online || !hasPlan;
    const blockedReason = (() => {
        if (!online) return trans('The machine is offline.');
        if (!hasPlan) return trans('Choose a plan to deploy.');
        if (deploy.deploying) {
            return trans(':app is deploying now. Wait for it to finish.', {
                app: deploy.service,
            });
        }

        return undefined;
    })();

    const live = shortSha(deploy.liveCommit);
    const builds = ['railpack', 'dockerfile', 'template'].includes(deploy.build.method);

    async function send(key: string, body: RedeployBody): Promise<boolean> {
        if (sendingNow.current) return false;
        setSending(key);
        try {
            const answer = await redeployApp(onWorkspace(appsRoutes.redeploy(args)).url, body);
            if (answer.ok) {
                onDeployed?.(answer.jobId, answer.deploy);

                return true;
            }
            if (key === 'commit') {
                setCommitError(answer.errors.commit ?? describe(answer.status, answer.body));
            } else {
                toast.error(describe(answer.status, answer.body));
            }
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setSending(null);
        }

        return false;
    }

    /* Deploy a branch, tag or commit. */
    function openCommit(open: boolean): void {
        if (open) {
            setCommitRef('');
            setCommitError(null);
        }
        setCommitOpen(open);
    }

    async function deployCommit(): Promise<void> {
        const value = commitRef.trim();
        if (!value) return;
        setCommitError(null);
        if (await send('commit', { commit: value })) setCommitOpen(false);
    }

    /* Upload a new version as a .zip. */
    useWatch(zip.error, (message) => {
        if (message) toast.error(message);
    });

    async function upload(file: File | undefined): Promise<void> {
        if (!file || sendingNow.current !== null || zip.uploading || deploy.deploying !== null) return;
        const source = await zip.upload(machineId, file);
        if (zipInput.current) zipInput.current.value = '';
        if (!source) return;
        setSending('upload');
        try {
            const json = await zip.post(
                onWorkspace(versionsStore(args)).url,
                JSON.stringify({
                    source: source.repo
                        .split('/')
                        .pop()
                        ?.replace(/\.git$/, ''),
                }),
                'application/json',
            );
            if (json.pushDeploysStopped === true) {
                toast.info(trans('Deploying each push is off now: uploaded code has no repository to push to.'));
            }
            if (typeof json.jobId === 'string') onDeployed?.(json.jobId, null);
        } catch (cause) {
            toast.error(errorMessage(cause, trans('Couldn’t start the deploy.')));
        } finally {
            setSending(null);
        }
    }

    useImperativeHandle(ref, () => ({ upload }));

    const label = (() => {
        if (zip.uploading) {
            return zip.progress >= 1
                ? trans('Unpacking…')
                : trans('Uploading :round%', {
                      round: String(Math.round(zip.progress * 100)),
                  });
        }
        if (sending) return trans('Starting…');
        if (deploy.deploying) return trans('Deploying…');

        return trans('Deploy');
    })();

    return (
        <>
            <input ref={zipInput} type="file" accept=".zip,application/zip" className="hidden" onChange={(event) => void upload(event.target.files?.[0])} />
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <DashButton variant="primary" icon={Plus} label={label} loading={busy} disabled={blocked} title={blockedReason} />
                </DropdownMenuTrigger>
                <DropdownMenuContent className="ds-modal w-72 font-ui" align="end">
                    {deploy.source === 'git' ? (
                        <>
                            <DropdownMenuItem className="items-start" onSelect={() => void send('latest', {})}>
                                <FilledIcon name="branch-fill" className="mt-0.5" />
                                <span className="flex min-w-0 flex-col">
                                    <span>{trans('Deploy latest commit')}</span>
                                    <span className={hint}>
                                        {trans('The newest commit on :branch', {
                                            branch: deploy.branch ?? 'main',
                                        })}
                                    </span>
                                </span>
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => openCommit(true)}>
                                <FilledIcon name="code-fill" />
                                {trans('Deploy a commit…')}
                            </DropdownMenuItem>
                            {live ? (
                                <DropdownMenuItem onSelect={() => void send('again', { latest: false })}>
                                    <FilledIcon name="update-fill" />
                                    {trans('Redeploy :sha', { sha: live })}
                                </DropdownMenuItem>
                            ) : null}
                        </>
                    ) : deploy.source === 'image' ? (
                        <DropdownMenuItem className="items-start" onSelect={() => void send('latest', {})}>
                            <FilledIcon name="download" className="mt-0.5" />
                            <span className="flex min-w-0 flex-col">
                                <span>{trans('Pull and deploy again')}</span>
                                {deploy.build.image ? <span className={cn(hint, 'truncate font-ui-mono')}>{deploy.build.image}</span> : null}
                            </span>
                        </DropdownMenuItem>
                    ) : (
                        <DropdownMenuItem disabled={!deploy.can.redeploy} className="items-start" onSelect={() => void send('again', {})}>
                            <FilledIcon name="update-fill" className="mt-0.5" />
                            <span className="flex min-w-0 flex-col">
                                <span>{trans('Deploy again')}</span>
                                {!deploy.can.redeploy ? <span className={hint}>{trans('The uploaded code was cleared. Upload it again below.')}</span> : null}
                            </span>
                        </DropdownMenuItem>
                    )}
                    {builds ? (
                        <DropdownMenuItem disabled={!deploy.can.rebuild} className="items-start" onSelect={() => void send('rebuild', { latest: false, no_cache: true })}>
                            <FilledIcon name="layers-fill" className="mt-0.5" />
                            <span className="flex min-w-0 flex-col">
                                <span>{trans('Rebuild without cache')}</span>
                                <span className={hint}>{deploy.can.rebuild ? trans('Builds what it runs now from scratch') : (deploy.update ?? trans('Only an app ServerOS builds can do this.'))}</span>
                            </span>
                        </DropdownMenuItem>
                    ) : null}
                    {deploy.source !== 'image' ? (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="items-start" onSelect={() => zipInput.current?.click()}>
                                <FilledIcon name="upload-fill" className="mt-0.5" />
                                <span className="flex min-w-0 flex-col">
                                    <span>{trans('Upload a new version (.zip)')}</span>
                                    {deploy.source === 'git' ? (
                                        <span className={hint}>
                                            {deploy.pushToDeploy?.on
                                                ? trans('Turns off deploying each push, and the app stops following :branch.', { branch: deploy.branch ?? 'main' })
                                                : trans('The app stops following :branch: uploaded code has no repository.', { branch: deploy.branch ?? 'main' })}
                                        </span>
                                    ) : null}
                                </span>
                            </DropdownMenuItem>
                        </>
                    ) : null}
                    {hasSettings ? (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => onSettings?.()}>
                                <FilledIcon name="sliders" />
                                {trans('Snapshots and database')}
                            </DropdownMenuItem>
                        </>
                    ) : null}
                </DropdownMenuContent>
            </DropdownMenu>

            <Dialog open={commitOpen} onOpenChange={openCommit}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Deploy a commit')}</DialogTitle>
                        <DialogDescription>
                            {trans('A branch or tag deploys its newest commit. The app keeps following :branch for later deploys.', { branch: deploy.branch ?? 'main' })}
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void deployCommit();
                        }}
                    >
                        <div className="grid gap-2">
                            <label htmlFor="deploy-ref" className="text-[13px]/5">
                                {trans('Branch, tag or commit')}
                            </label>
                            <div className="dash-field">
                                <input
                                    id="deploy-ref"
                                    value={commitRef}
                                    onChange={(event) => setCommitRef(event.target.value)}
                                    className="font-ui-mono"
                                    placeholder={trans('v1.4, a1b2c3d or a branch')}
                                    autoComplete="off"
                                    spellCheck={false}
                                    maxLength={255}
                                    autoFocus
                                />
                            </div>
                            {commitError ? (
                                <p className="text-[12px]/4 text-status-down" role="alert">
                                    {commitError}
                                </p>
                            ) : null}
                        </div>
                        <div className="flex justify-end gap-2">
                            <DashButton size="sm" label={trans('Cancel')} onClick={() => setCommitOpen(false)} />
                            <DashButton size="sm" type="submit" variant="primary" label={trans('Deploy')} loading={sending === 'commit'} disabled={!commitRef.trim()} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
