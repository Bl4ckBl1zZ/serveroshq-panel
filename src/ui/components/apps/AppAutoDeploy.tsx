/** resources/js/components/apps/AppAutoDeploy.vue */
import { useRef, useState } from 'react';
import type { AppDeploy, Hook } from '@/ui/components/apps/appTypes';
import { fieldErrors, sendJson } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashTray from '@/ui/components/dash/DashTray';
import FilterPills from '@/ui/components/dash/FilterPills';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useMediaQuery, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';
import hookRoutes from '@/ui/routes/workspace/apps/hook';

type Props = {
    deploy: AppDeploy;
    workspaceSlug: string;
    machineId: number;
    canManage: boolean;
    onChanged?: () => void;
};

type Provider = 'github' | 'gitlab' | 'gitea' | 'bitbucket' | 'ci';

type SettingKey = 'push_branch' | 'deploy_on_push' | 'push_only_newest';

const hookSenders: Record<string, string> = {
    'hook:github': 'GitHub',
    'hook:gitlab': 'GitLab',
    'hook:gitea': 'Gitea',
    'hook:bitbucket': 'Bitbucket',
};

function hostOf(repo: string | null): string | null {
    const match = /^(?:https?:\/\/|git@)([^/:]+)/.exec(repo ?? '');

    return match?.[1] ?? null;
}

function providerFor(name: string | null): Provider {
    if (!name) return 'ci';
    if (name.includes('gitlab')) return 'gitlab';
    if (name.includes('bitbucket')) return 'bitbucket';
    if (name.includes('gitea') || name.includes('codeberg')) return 'gitea';
    if (name === 'github.com') return 'github';

    return 'ci';
}

export default function AppAutoDeploy({ deploy, workspaceSlug, machineId, canManage, onChanged }: Props) {
    // On a phone, a row's control goes under its label.
    const narrow = useMediaQuery('(max-width: 639px)');

    const args = {
        workspace: workspaceSlug,
        machine: machineId,
        service: deploy.service,
    };

    const fromGit = deploy.source === 'git';
    const [branch, setBranch] = useState(deploy.branch ?? 'main');
    const [onPush, setOnPush] = useState(deploy.pushToDeploy?.on ?? false);
    const [onlyNewest, setOnlyNewest] = useState(deploy.pushToDeploy?.onlyNewest ?? true);
    const [saving, setSavingState] = useState<SettingKey | null>(null);
    const savingNow = useRef<SettingKey | null>(null);
    const setSaving = (value: SettingKey | null) => {
        savingNow.current = value;
        setSavingState(value);
    };
    const [errors, setErrors] = useState<Record<string, string>>({});

    useWatch(deploy.pushToDeploy, (push) => {
        if (savingNow.current) return;
        setOnPush(push?.on ?? false);
        setOnlyNewest(push?.onlyNewest ?? true);
    });
    useWatch(deploy.branch, (next) => {
        if (savingNow.current !== 'push_branch') setBranch(next ?? 'main');
    });

    const host = hostOf(deploy.repo);

    async function saveSetting(key: SettingKey, value: string | boolean): Promise<boolean> {
        setSaving(key);
        setErrors((current) => {
            const next = { ...current };
            delete next[key];
            return next;
        });
        try {
            const answer = await sendJson(onWorkspace(appsRoutes.settings(args)).url, 'PUT', { [key]: value });
            if (answer.status === 422) {
                setErrors((current) => ({ ...current, ...fieldErrors(answer.body) }));

                return false;
            }
            if (!answer.ok) {
                toast.error(describe(answer.status, answer.body));

                return false;
            }
            onChanged?.();

            return true;
        } catch (cause) {
            toast.error(errorMessage(cause));

            return false;
        } finally {
            setSaving(null);
        }
    }

    async function saveBranch(): Promise<void> {
        const next = branch.trim();
        if (!next || next === (deploy.branch ?? 'main')) {
            setBranch(deploy.branch ?? 'main');

            return;
        }
        if (await saveSetting('push_branch', next)) {
            toast.success(
                trans(':app follows :branch now.', {
                    app: deploy.service,
                    branch: next,
                }),
            );
        }
    }

    async function togglePush(on: boolean): Promise<void> {
        if (!(await saveSetting('deploy_on_push', on))) setOnPush(!on);
    }

    async function toggleNewest(on: boolean): Promise<void> {
        if (!(await saveSetting('push_only_newest', on))) setOnlyNewest(!on);
    }

    /* The deploy hook */
    const [hook, setHook] = useState<Hook | null>(deploy.hook);
    const [madeUrl, setMadeUrl] = useState<string | null>(null);
    const [hookBusy, setHookBusy] = useState<'make' | 'revoke' | null>(null);
    const [confirm, setConfirm] = useState<'regenerate' | 'revoke' | null>(null);

    useWatch(deploy.hook, (next) => setHook(next));

    async function makeHook(): Promise<void> {
        setConfirm(null);
        setHookBusy('make');
        try {
            const answer = await sendJson(onWorkspace(hookRoutes.store(args)).url, 'POST');
            if (!answer.ok) {
                toast.error(describe(answer.status, answer.body));

                return;
            }
            setMadeUrl(String(answer.body.url ?? ''));
            setHook(answer.body.hook as Hook);
            onChanged?.();
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setHookBusy(null);
        }
    }

    async function revokeHook(): Promise<void> {
        setConfirm(null);
        setHookBusy('revoke');
        try {
            const answer = await sendJson(onWorkspace(hookRoutes.destroy(args)).url, 'DELETE');
            if (!answer.ok) {
                toast.error(describe(answer.status, answer.body));

                return;
            }
            setMadeUrl(null);
            setHook(answer.body.hook as Hook);
            toast.success(trans('The deploy hook is off. Its address stops working.'));
            onChanged?.();
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setHookBusy(null);
        }
    }

    const [copied, setCopied] = useState(false);
    function copy(value: string): void {
        void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        });
    }

    const hookUsed = (() => {
        const current = hook;
        if (!current?.exists) return null;
        if (!current.lastUsedAt) return trans('Not used yet.');
        const from = current.lastTrigger ? hookSenders[current.lastTrigger] : null;

        return from
            ? trans('Last used :when, by a push on :from.', {
                  when: timeAgo(current.lastUsedAt),
                  from,
              })
            : trans('Last used :when.', { when: timeAgo(current.lastUsedAt) });
    })();

    const hookMade = (() => {
        const current = hook;
        if (!current?.exists) return null;

        return [current.hint ? trans('Address ending :hint', { hint: current.hint }) : null, current.by ? trans('made by :name', { name: current.by }) : null, current.createdAt ? timeAgo(current.createdAt) : null]
            .filter(Boolean)
            .join(' · ');
    })();

    const [provider, setProvider] = useState<Provider>(() => providerFor(host));
    useWatch(host, (name) => setProvider(providerFor(name)));

    const providers = [
        { value: 'github' as const, label: 'GitHub' },
        { value: 'gitlab' as const, label: 'GitLab' },
        { value: 'gitea' as const, label: 'Gitea, Forgejo' },
        { value: 'bitbucket' as const, label: 'Bitbucket' },
        { value: 'ci' as const, label: trans('Any CI') },
    ].filter((option) => fromGit || option.value === 'ci');

    const steps = (() => {
        const branchName = deploy.branch ?? 'main';
        switch (provider) {
            case 'github':
                return trans('In the repository: Settings › Webhooks › Add webhook. Paste the address, choose application/json, and keep “Just the push event”. Pushes to :branch deploy.', { branch: branchName });
            case 'gitlab':
                return trans('In the project: Settings › Webhooks. Paste the address and tick Push events. Pushes to :branch deploy.', { branch: branchName });
            case 'gitea':
                return trans('In the repository: Settings › Webhooks › Add webhook › Gitea or Forgejo. Paste the address and choose push events. Pushes to :branch deploy.', { branch: branchName });
            case 'bitbucket':
                return trans('In the repository: Repository settings › Webhooks › Add webhook. Paste the address and tick Repository push. Pushes to :branch deploy.', { branch: branchName });
            default:
                return fromGit
                    ? trans('Send a POST to deploy the newest commit of :branch. Send {"commit":"<sha or tag>"} as JSON to deploy that one.', { branch: branchName })
                    : trans('Send a POST to pull the image and deploy it again.');
        }
    })();

    const curl = `curl -X POST ${madeUrl ?? trans('<the hook address>')}`;

    return (
        <>
            {fromGit ? (
                <DashTray icon="branch-fill" title={trans('Branch and pushes')} panelClass="px-[18px] pt-1 pb-1">
                    <SettingsRow label={trans('Branch')} hint={trans('Deploy latest commit, pushes and the deploy hook all deploy this branch.')} labelFor="app-branch" error={errors.push_branch} stack={narrow}>
                        <div className="dash-field w-[220px] max-w-full">
                            <input
                                id="app-branch"
                                value={branch}
                                onChange={(event) => setBranch(event.target.value)}
                                className="font-ui-mono text-[12.5px]"
                                spellCheck={false}
                                autoComplete="off"
                                maxLength={200}
                                disabled={!canManage || saving === 'push_branch'}
                                onBlur={() => void saveBranch()}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                        event.preventDefault();
                                        event.currentTarget.blur();
                                    }
                                }}
                            />
                        </div>
                    </SettingsRow>
                    <SettingsRow
                        label={trans('Deploy each push')}
                        hint={
                            deploy.pushToDeploy
                                ? trans('Each push to :branch deploys it, through the ServerOS app on GitHub.', { branch: deploy.branch ?? 'main' })
                                : trans('This works for GitHub repositories. For :host, use the deploy hook below.', { host: host ?? trans('this repository') })
                        }
                        error={errors.deploy_on_push}
                    >
                        {deploy.pushToDeploy ? (
                            <DashSwitch
                                value={onPush}
                                onValueChange={(on) => {
                                    setOnPush(on);
                                    void togglePush(on);
                                }}
                                label={trans('Deploy each push')}
                                disabled={!canManage || saving !== null}
                            />
                        ) : null}
                    </SettingsRow>
                    {deploy.pushToDeploy && onPush ? (
                        <SettingsRow
                            label={trans('Only build the newest push')}
                            hint={onlyNewest ? trans('A push that comes in while it’s deploying waits, and a newer push replaces it.') : trans('Every push deploys as it comes in, even while another is deploying.')}
                            error={errors.push_only_newest}
                        >
                            <DashSwitch
                                value={onlyNewest}
                                onValueChange={(on) => {
                                    setOnlyNewest(on);
                                    void toggleNewest(on);
                                }}
                                label={trans('Only build the newest push')}
                                disabled={!canManage || saving !== null}
                            />
                        </SettingsRow>
                    ) : null}
                </DashTray>
            ) : null}

            {hook ? (
                <DashTray
                    icon="plug"
                    title={trans('Deploy hook')}
                    actions={
                        canManage ? (
                            hook.exists ? (
                                <>
                                    <DashButton size="sm" label={trans('Make a new address')} loading={hookBusy === 'make'} disabled={hookBusy !== null} onClick={() => setConfirm('regenerate')} />
                                    <DashButton size="sm" label={trans('Turn off')} loading={hookBusy === 'revoke'} disabled={hookBusy !== null} onClick={() => setConfirm('revoke')} />
                                </>
                            ) : (
                                <DashButton size="sm" label={trans('Make a deploy hook')} loading={hookBusy === 'make'} onClick={() => void makeHook()} />
                            )
                        ) : undefined
                    }
                >
                    <div className="flex flex-col gap-3 px-[18px] pt-3 pb-3.5">
                        <p className="text-[13px]/5 text-fg-secondary">
                            {fromGit
                                ? trans('An address that deploys :app when something sends a POST to it: a push on GitLab, Gitea, Bitbucket or GitHub, or a step in your CI.', { app: deploy.service })
                                : trans('An address that pulls the image and deploys :app again when something sends a POST to it, like your CI after it pushes a new image.', { app: deploy.service })}
                        </p>

                        {madeUrl ? (
                            <div className="flex flex-col gap-2 rounded-[10px] border-[0.5px] border-edge-tray-panel bg-surface-well px-3 py-2.5">
                                <div className="flex min-w-0 items-center gap-2">
                                    <code className="min-w-0 flex-1 truncate font-ui-mono text-[12px]/5 text-fg-primary select-all">{madeUrl}</code>
                                    <DashButton size="sm" variant="primary" label={copied ? trans('Copied') : trans('Copy')} onClick={() => copy(madeUrl)} />
                                </div>
                                <p className="text-[12px]/4 text-fg-muted">{trans('Copy it now. ServerOS keeps only a fingerprint of it, so it can’t show it again.')}</p>
                            </div>
                        ) : hook.exists ? (
                            <div className="flex flex-col text-[12.5px]/[18px]" suppressHydrationWarning>
                                <span className="text-fg-primary" suppressHydrationWarning>
                                    {hookMade}
                                </span>
                                <span className="text-fg-muted" suppressHydrationWarning>
                                    {hookUsed}
                                </span>
                            </div>
                        ) : (
                            <p className="text-[12.5px]/[18px] text-fg-muted">{trans('No deploy hook yet.')}</p>
                        )}

                        <div className="flex flex-col gap-2 border-t-[0.5px] border-edge-tabs pt-3">
                            <FilterPills value={provider} onValueChange={setProvider} options={providers} label={trans('Set it up on')} className="self-start max-sm:max-w-full max-sm:overflow-x-auto" />
                            <p className="text-[12.5px]/[18px] text-fg-secondary">{steps}</p>
                            {provider === 'ci' ? <code className="truncate rounded-[6px] bg-surface-well px-2 py-1 font-ui-mono text-[12px]/5 text-fg-primary">{curl}</code> : null}
                        </div>
                    </div>
                </DashTray>
            ) : null}

            <Dialog
                open={confirm !== null}
                onOpenChange={(open) => {
                    if (!open) setConfirm(null);
                }}
            >
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{confirm === 'revoke' ? trans('Turn the deploy hook off?') : trans('Make a new address?')}</DialogTitle>
                        <DialogDescription>
                            {confirm === 'revoke'
                                ? trans('Its address stops working straight away, so anything that sends to it stops deploying :app.', { app: deploy.service })
                                : trans('The address you have now stops working. Put the new one wherever the old one was.')}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex justify-end gap-2">
                        <DashButton size="sm" label={trans('Cancel')} onClick={() => setConfirm(null)} />
                        <DashButton
                            size="sm"
                            variant={confirm === 'revoke' ? 'danger' : 'primary'}
                            label={confirm === 'revoke' ? trans('Turn off') : trans('Make a new address')}
                            onClick={() => void (confirm === 'revoke' ? revokeHook() : makeHook())}
                        />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
