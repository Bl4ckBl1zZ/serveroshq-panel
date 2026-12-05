'use client';

/** resources/js/pages/auth/OAuthAuthorize.vue */
import { ArrowLeftRight } from 'lucide-react';
import { useState } from 'react';
import InputError from '@/ui/components/InputError';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuOption } from '@/ui/components/ui/select';
import AiBrandIcon from '@/ui/components/workspace/AiBrandIcon';
import TickBox from '@/ui/components/workspace/TickBox';
import type { AiBrand } from '@/ui/lib/aiBrands';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import { oauthAudienceFor } from '@/ui/lib/oauthAudiences';
import { SolarMonitor as Monitor, SolarShieldAlert as ShieldAlert, SolarShieldCheck as ShieldCheck, SolarTriangleAlert as TriangleAlert } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';

type Props = {
    problem?: string;
    request?: string;
    client?: {
        name: string;
        known: AiBrand | null;
        redirectHost: string;
        redirectUri: string;
        local: boolean;
        registeredAt: string | null;
    };
    workspaces?: {
        id: number;
        name: string;
        host: string;
        role: string | null;
        canChange: boolean;
    }[];
    fixedWorkspace?: boolean;
    requested?: string[];
    scopes?: Record<string, { label: string; description: string }>;
    twoFactor?: boolean;
    account?: string;
    errors?: Record<string, string>;
};

const knownNames: Record<string, string> = {
    claude: 'Claude',
    openai: 'ChatGPT',
    cursor: 'Cursor',
    copilot: 'VS Code',
    windsurf: 'Windsurf',
};

export default function OAuthAuthorize(props: Props) {
    const { problem, client, workspaces, fixedWorkspace, requested, scopes, twoFactor, account, errors } = props;

    const page = usePage();
    const audience = oauthAudienceFor(page.props);

    const [workspaceId, setWorkspaceId] = useState<number | null>(workspaces?.[0]?.id ?? null);
    const workspaceOptions: SelectMenuOption<number>[] = (workspaces ?? []).map((w) => ({
        value: w.id,
        label: `${w.name} (${w.role ?? ''})`,
    }));
    const workspace = workspaces?.find((w) => w.id === workspaceId);

    const readScope = audience?.read ?? 'workspace:read';
    const writeScope = audience?.write ?? 'workspace:write';
    const canChange = audience ? true : (workspace?.canChange ?? false);

    const wantsWrite = requested?.includes(writeScope) ?? false;
    const wantsCommands = requested?.includes('workspace:commands') ?? false;
    const [wantWrite, setWrite] = useState(wantsWrite && canChange);
    // The box is ticked per workspace: a read-only role can't carry it over from another one.
    const write = wantWrite && canChange;
    const [commands, setCommands] = useState(false);
    const [code, setCode] = useState('');

    const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);

    function decide(decision: 'approve' | 'deny'): void {
        router.post(
            '/oauth/authorize',
            {
                request: props.request,
                decision,
                workspace: workspaceId,
                write,
                commands: !audience && write && commands,
                code: !audience && write && commands ? code.trim() : null,
            },
            {
                onStart: () => setBusy(decision),
                onFinish: () => setBusy(null),
            },
        );
    }

    return (
        <>
            <Head title={trans('Connect an AI app')} />

            {problem ? (
                <div className="flex flex-col items-center gap-3 py-2 text-center" role="alert">
                    <ShieldAlert className="size-8 text-(--ds-red)" strokeWidth={1.5} aria-hidden="true" />
                    <p className="text-[14px]/6 text-(--ds-text-secondary)">{problem}</p>
                </div>
            ) : client && (workspaces || audience) ? (
                <form
                    className="flex flex-col gap-5"
                    onSubmit={(e) => {
                        e.preventDefault();
                        decide('approve');
                    }}
                >
                    <div className="flex items-center justify-center gap-3" aria-hidden="true">
                        <span className="flex size-12 items-center justify-center rounded-[12px] bg-(--ds-field) ring-1 ring-(--ds-border)">
                            <AiBrandIcon brand={client.known ?? 'mcp'} className="size-6" />
                        </span>
                        <ArrowLeftRight className="size-4 text-(--ds-text-faint)" />
                        <span className="flex size-12 items-center justify-center rounded-[12px] bg-(--ds-field) ring-1 ring-(--ds-border)">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src="/images/landing/serveros-logo.svg" alt="" className="size-6 dark:invert-0" />
                        </span>
                    </div>

                    <div className="flex flex-col gap-1 text-center">
                        <p className="text-[15px]/6 font-semibold">
                            {trans(':name wants to use :value', {
                                name: client.name,
                                value: String(audience ? trans(audience.name) : fixedWorkspace ? (workspace?.name ?? '') : trans('a workspace')),
                            })}
                        </p>
                        {client.known ? (
                            <p className="flex items-center justify-center gap-1.5 text-[12.5px]/5 text-(--ds-green)">
                                <ShieldCheck className="size-3.5" />
                                {trans('Access can only go to :value (:redirectHost).', {
                                    value: knownNames[client.known],
                                    redirectHost: client.redirectHost,
                                }) + ' '}
                            </p>
                        ) : client.local ? (
                            <p className="flex items-center justify-center gap-1.5 text-[12.5px]/5 text-(--ds-text-muted)">
                                <Monitor className="size-3.5" />
                                {trans('Access goes to an app on this computer.') + ' '}
                            </p>
                        ) : (
                            <p className="text-[12.5px]/5 text-(--ds-amber)">
                                {' ' + trans('ServerOS can’t verify this app. Only continue if you started this from an app you trust.') + ' '}
                            </p>
                        )}
                    </div>

                    {audience ? (
                        <div className="flex flex-col gap-1.5">
                            <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('Where')}</span>
                            <p className="rounded-md border border-(--ds-border) bg-(--ds-field)/50 px-3 py-2 text-[13px]/5">
                                <span className="font-medium">{trans(audience.name)}</span>
                                <span className="text-(--ds-text-muted)"> {' ' + trans(audience.where)}</span>
                            </p>
                        </div>
                    ) : (
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="oauth-workspace" className="text-[13px]/5 font-medium text-(--ds-text-muted)">
                                {trans('Workspace')}
                            </label>
                            {!fixedWorkspace && (workspaces?.length ?? 0) > 1 ? (
                                <SelectMenu
                                    id="oauth-workspace"
                                    value={workspaceId}
                                    onValueChange={(v: number) => setWorkspaceId(v)}
                                    options={workspaceOptions}
                                    className="h-9 rounded-md border border-(--ds-border) bg-(--ds-field) px-2.5 text-[13px]/5"
                                />
                            ) : (
                                <p id="oauth-workspace" className="rounded-md border border-(--ds-border) bg-(--ds-field)/50 px-3 py-2 text-[13px]/5">
                                    <span className="font-medium">{workspace?.name}</span>
                                    <span className="text-(--ds-text-muted)">
                                        {' '}
                                        · {workspace?.role} · {workspace?.host}
                                    </span>
                                </p>
                            )}
                            <InputError message={errors?.workspace} />
                        </div>
                    )}

                    <fieldset className="flex flex-col gap-2">
                        <legend className="mb-1.5 text-[13px]/5 font-medium text-(--ds-text-muted)">{' ' + trans('It may') + ' '}</legend>
                        <label className="flex items-start gap-2.5 text-[13px]/5">
                            <TickBox value={true} disabled className="mt-0.5" />
                            <span>
                                <span className="font-medium">{scopes?.[readScope]?.label}</span>
                                <span className="block text-(--ds-text-muted)">{scopes?.[readScope]?.description}</span>
                            </span>
                        </label>
                        {wantsWrite ? (
                            <label className={cn('flex items-start gap-2.5 text-[13px]/5', canChange ? 'cursor-pointer' : 'opacity-50')}>
                                <TickBox value={write} onValueChange={setWrite} disabled={!canChange} className="mt-0.5" />
                                <span>
                                    <span className="font-medium">{scopes?.[writeScope]?.label}</span>
                                    <span className="block text-(--ds-text-muted)">
                                        {canChange ? scopes?.[writeScope]?.description : trans('Your role here is read-only.')}
                                    </span>
                                </span>
                            </label>
                        ) : null}
                        {wantsCommands && !audience ? (
                            <label className={cn('flex items-start gap-2.5 text-[13px]/5', write && twoFactor ? 'cursor-pointer' : 'opacity-50')}>
                                <TickBox value={commands} onValueChange={setCommands} disabled={!write || !twoFactor} className="mt-0.5" />
                                <span>
                                    <span className="font-medium">{scopes?.['workspace:commands']?.label}</span>
                                    <span className="block text-(--ds-text-muted)">
                                        {twoFactor ? scopes?.['workspace:commands']?.description : trans('Turn on two-factor authentication to allow this.')}
                                    </span>
                                </span>
                            </label>
                        ) : null}
                        {wantsCommands && !audience && write && commands ? (
                            <label className="flex flex-col gap-1.5 text-[13px]/5">
                                <span className="text-(--ds-text-muted)">{trans('Enter the 6-digit code from your authenticator app')}</span>
                                <input
                                    value={code}
                                    onChange={(e) => setCode(e.target.value)}
                                    inputMode="numeric"
                                    autoComplete="one-time-code"
                                    maxLength={6}
                                    placeholder="000000"
                                    className="h-9 rounded-md border border-(--ds-border) bg-(--ds-field) px-3 font-ui-mono text-[13px]/5"
                                />
                            </label>
                        ) : null}
                        <InputError message={errors?.commands} />
                    </fieldset>

                    <div className="flex gap-2.5 rounded-[10px] border border-(--ds-amber)/30 bg-(--ds-amber)/8 px-3 py-2.5 text-[12.5px]/5 text-(--ds-text-secondary)">
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-(--ds-amber)" aria-hidden="true" />
                        {audience ? (
                            <span>{' ' + trans(audience.notice) + ' '}</span>
                        ) : (
                            <span>
                                {' ' +
                                    trans(
                                        'MCP is experimental and may cause issues. The app acts as you, on real machines. You can disconnect it any time in Settings › AI and MCP.',
                                    ) +
                                    ' '}
                            </span>
                        )}
                    </div>

                    <div className="flex flex-col gap-2">
                        <button type="submit" className={appButtonClasses('primary', 'md', 'w-full')} disabled={busy !== null || (!audience && !workspaceId)}>
                            {busy === 'approve' ? trans('Connecting…') : trans('Approve')}
                        </button>
                        <button type="button" className={appButtonClasses('secondary', 'md', 'w-full')} disabled={busy !== null} onClick={() => decide('deny')}>
                            {busy === 'deny' ? trans('Saying no…') : trans('Deny')}
                        </button>
                    </div>

                    <p className="text-center text-[12px]/4 text-(--ds-text-faint)">
                        {' ' +
                            trans('Signed in as :account · access goes to', {
                                account: String(account ?? ''),
                            })}{' '}
                        <span className="font-ui-mono break-all">{client.redirectUri}</span>
                    </p>
                </form>
            ) : null}
        </>
    );
}

OAuthAuthorize.layout = () => ({
    title: trans('Connect an AI app'),
    description: trans('An app wants to work in ServerOS for you.'),
});
