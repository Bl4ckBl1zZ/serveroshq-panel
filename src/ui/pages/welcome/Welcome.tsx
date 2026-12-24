/** resources/js/pages/welcome/Welcome.vue */
import { ArrowLeft, Briefcase, Check, CodeXml, Copy, Eye, LoaderCircle, LockKeyhole, Server } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ComponentType, FormEvent } from 'react';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import WelcomeBand from '@/ui/components/welcome/WelcomeBand';
import ShellCommand from '@/ui/components/workspace/ShellCommand';
import { updateTheme } from '@/ui/composables/useAppearance';
import type { Appearance } from '@/ui/composables/useAppearance';
import { packageModules } from '@/ui/extensions';
import { track } from '@/ui/lib/analytics';
import { docsUrl } from '@/ui/lib/docs';
import { errorMessage, failIfBad } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import type { PolicySettings } from '@/ui/lib/machinePolicies';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { logout } from '@/ui/routes';
import machinesRoutes from '@/ui/routes/workspace/machines';
import { status as connectStatus } from '@/ui/routes/workspace/machines/connect';
import { store as storeApiKey } from '@/ui/routes/workspace/settings/api/keys';
import welcomeRoutes from '@/ui/routes/workspace/welcome';
import type { SharedProps, Workspace } from '@/ui/types';

// The welcome steps a new workspace goes through before its dashboard: what it runs, what ServerOS
// should do on its servers, then connecting the first one. It's laid out like serveros.com's sign-up
// and onboarding (the form on the navy, the pixel band beside it showing the part of the dashboard
// each step is about), so a self-hosted panel starts the same way. There's no plan to pick.

type Segment = 'own' | 'agency' | 'hosting' | 'exploring';
type Servers = '1' | '2-5' | '6-20' | '20+';
type Step = 'about' | 'control' | 'connect';
type Switch = 'discovery' | 'logs' | 'security_watch' | 'error_reports';
type Method = 'command' | 'api';

// The panel sends more than these (plans, prices) for older pages; this one doesn't read them.
type Props = {
    workspace: Workspace;
    answers: {
        segment: Segment | null;
        servers: Servers | null;
        team: boolean | null;
        control: PolicySettings | null;
    };
    presets: Record<Segment, PolicySettings>;
    canConnect: boolean;
    apiUrl: string;
};

type ConnectState = 'waiting' | 'expired' | 'enrolled' | 'connected' | 'discovered';

type StageState = 'idle' | 'wait' | 'done' | 'expired';
type Stage = { state: StageState; title: string; body: string };

// What a package adds to the connect step, under the command, until a server joins.
const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/welcome/Welcome');

const steps: Step[] = ['about', 'control', 'connect'];
const serverBands: Servers[] = ['1', '2-5', '6-20', '20+'];

// The band's picture for each step: real screens from the dashboard.
const shots: { step: Step; src: string; shown: number }[] = [
    { step: 'about', src: '/images/welcome/dashboard.webp', shown: 1200 },
    { step: 'control', src: '/images/welcome/services.webp', shown: 690 },
    { step: 'connect', src: '/images/welcome/machines.webp', shown: 1200 },
];

const isConnected = (state: ConnectState): boolean => ['enrolled', 'connected', 'discovered'].includes(state);

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function Welcome({ workspace, answers, presets, canConnect, apiUrl }: Props) {
    const page = usePage<SharedProps>();

    const [step, setStep] = useState<Step>(() => (answers.segment === null ? 'about' : answers.control === null ? 'control' : 'connect'));
    const stepIndex = steps.indexOf(step);
    // "Setting up :workspace", split around the name so it can stand out in any language.
    const settingUp = trans('Setting up :workspace', { workspace: '\u0000' }).split('\u0000');

    const segments: { key: Segment; icon: ComponentType<{ className?: string }>; title: string; body: string }[] = [
        { key: 'own', icon: CodeXml, title: trans('My own apps and sites'), body: trans('A product, side projects or a company’s servers') },
        { key: 'agency', icon: Briefcase, title: trans('Client sites'), body: trans('An agency or freelancer looking after clients') },
        { key: 'hosting', icon: Server, title: trans('Hosting for customers'), body: trans('VPS, game servers or web hosting you sell') },
        { key: 'exploring', icon: Eye, title: trans('Just looking around'), body: trans('Trying it out on a test server') },
    ];

    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);

    function show(next: Step): void {
        setStep(next);
        setFailure(null);
        window.scrollTo({ top: 0 });
    }

    // ---- 1. about ---------------------------------------------------------------

    // What ServerOS does on their servers (step 2), set from what they run until they change it.
    const [control, setControl] = useState<PolicySettings>(() => ({
        ...(answers.control ?? presets[answers.segment ?? 'own'] ?? presets.own),
    }));

    const [segment, setSegment] = useState<Segment | null>(answers.segment);
    const [servers, setServers] = useState<Servers | null>(answers.servers);
    const [team, setTeam] = useState<boolean | null>(answers.team);
    const [missing, setMissing] = useState<string | null>(null);

    // Picking what they run swaps in its preset, until they've set the switches themselves.
    function pickSegment(value: Segment): void {
        setSegment(value);
        setMissing(null);
        if (answers.control === null) {
            setControl({ ...presets[value] });
        }
    }

    function saveAbout(event: FormEvent): void {
        event.preventDefault();
        if (busy) return;
        if (segment === null) {
            setMissing(trans('Choose what you’re running.'));
            return;
        }
        if (servers === null) {
            setMissing(trans('Choose how many servers.'));
            return;
        }
        if (team === null) {
            setMissing(trans('Choose who’ll use it.'));
            return;
        }
        setBusy(true);
        router.post(
            onWorkspace(welcomeRoutes.about(workspace.slug)).url,
            { segment, servers, team },
            {
                preserveScroll: true,
                preserveState: true,
                onSuccess: () => {
                    track('welcome_step_completed', { step: 'about', segment, servers, team });
                    show('control');
                },
                onError: (errors) => setFailure(Object.values(errors)[0] ?? null),
                onFinish: () => setBusy(false),
            },
        );
    }

    // ---- 2. control -------------------------------------------------------------

    const switches: { key: Switch; title: string; body: string }[] = [
        { key: 'discovery', title: trans('Find what’s running'), body: trans('Apps, sites and databases already on your servers.') },
        { key: 'logs', title: trans('Collect logs'), body: trans('Your services’ logs, searchable in one place.') },
        { key: 'security_watch', title: trans('Security checks'), body: trans('SSH settings, failed sign-ins and security updates.') },
        { key: 'error_reports', title: trans('Error reports'), body: trans('Daemon crashes, sent to us with secrets removed.') },
    ];

    function saveControl(event: FormEvent): void {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        router.post(
            onWorkspace(welcomeRoutes.control(workspace.slug)).url,
            { ...control },
            {
                preserveScroll: true,
                preserveState: true,
                onSuccess: () => {
                    track('welcome_step_completed', { step: 'control', segment, ...control });
                    show('connect');
                },
                onError: (errors) => setFailure(Object.values(errors)[0] ?? null),
                onFinish: () => setBusy(false),
            },
        );
    }

    // ---- 3. connect -------------------------------------------------------------

    const [method, setMethod] = useState<Method>(answers.segment === 'hosting' || answers.servers === '20+' ? 'api' : 'command');
    const [command, setCommand] = useState('');
    const [commandError, setCommandError] = useState('');
    const enrolmentId = useRef<number | null>(null);
    const [expiresAt, setExpiresAt] = useState<number | null>(null);
    const [connectState, setConnectState] = useState<ConnectState>('waiting');
    const connectStateRef = useRef<ConnectState>('waiting');
    const [machineName, setMachineName] = useState<string | null>(null);
    const [serviceCount, setServiceCount] = useState(0);
    const [discovery, setDiscovery] = useState(true);
    const [now, setNow] = useState(() => Date.now());
    const poller = useRef<ReturnType<typeof setInterval> | null>(null);
    const clock = useRef<ReturnType<typeof setInterval> | null>(null);

    function changeConnectState(value: ConnectState): void {
        connectStateRef.current = value;
        setConnectState(value);
    }

    function stopPolling(): void {
        if (poller.current) clearInterval(poller.current);
        if (clock.current) clearInterval(clock.current);
        poller.current = null;
        clock.current = null;
    }
    useEffect(() => stopPolling, []);

    const connected = isConnected(connectState);

    function expiry(): string {
        if (connected) return trans('Used');
        if (connectState === 'expired') return trans('Expired');
        if (expiresAt === null) return trans('Works once, for 15 minutes');
        const left = Math.max(0, Math.round((expiresAt - now) / 1000));

        return trans('Works once · :time left', {
            time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`,
        });
    }

    function joinStage(): Stage {
        const name = machineName ?? trans('Your server');
        if (connected) {
            return { state: 'done', title: trans(':name is connected', { name }), body: trans('You’ll find it under Machines.') };
        }
        if (connectState === 'expired') {
            return { state: 'expired', title: trans('That command expired'), body: trans('Get a new one, then run it on the server.') };
        }

        return {
            state: command ? 'wait' : 'idle',
            title: trans('Waiting for your server'),
            body: trans('Keep this page open. It shows up here when it connects.'),
        };
    }

    function findStage(): Stage {
        if (connected && !discovery) {
            return { state: 'idle', title: trans('Finding what’s running is off'), body: trans('Turn it on in Settings when you want it.') };
        }
        if (connectState === 'discovered') {
            return {
                state: 'done',
                title: serviceCount === 1 ? trans('Found 1 service') : trans('Found :count services', { count: String(serviceCount) }),
                body: trans('You’ll find them under Services.'),
            };
        }
        if (connected) {
            return { state: 'wait', title: trans('Finding what’s running'), body: trans('Looking at its apps, sites, databases and ports.') };
        }

        return { state: 'idle', title: trans('Find what’s running'), body: trans('Apps, sites and databases, with the ports they use.') };
    }

    async function poll(): Promise<void> {
        if (enrolmentId.current === null || document.visibilityState !== 'visible') return;
        try {
            const route = connectStatus({ workspace: workspace.slug, enrolment: enrolmentId.current });
            const response = await fetch(onWorkspace(route).url, {
                credentials: 'same-origin',
                headers: { Accept: 'application/json' },
                cache: 'no-store',
            });
            if (!response.ok) return;
            const result = await response.json();
            const before = connectStateRef.current;
            const finds = result.discovery ?? true;
            changeConnectState(result.state);
            setMachineName(result.machineName);
            setServiceCount(result.services);
            setDiscovery(finds);
            if (result.state !== before && result.state !== 'waiting') {
                track('welcome_connect_state', { state: result.state });
            }
            if (result.state === 'expired' || result.state === 'discovered' || (isConnected(result.state) && !finds)) {
                stopPolling();
            }
        } catch {}
    }

    async function createCommand(): Promise<void> {
        if (!canConnect) return;
        setCommandError('');
        setCommand('');
        setExpiresAt(null);
        changeConnectState('waiting');
        stopPolling();
        try {
            const url = onWorkspace(machinesRoutes.connect(workspace.slug)).url;
            const response = await fetch(url, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({ replace: true }),
            });
            await failIfBad(response);
            const result = await response.json();
            setCommand(result.command);
            enrolmentId.current = result.enrolmentId;
            setExpiresAt(Date.parse(result.expiresAt));
            setNow(Date.now());
            poller.current = setInterval(() => void poll(), 4000);
            clock.current = setInterval(() => setNow(Date.now()), 1000);
        } catch (cause) {
            setCommandError(errorMessage(cause, trans('Could not make an install command.')));
        }
    }

    // Vue's watch(step, ..., { immediate: true }).
    const onStep = useEffectEvent(() => {
        if (step === 'connect' && command === '') void createCommand();
    });
    useEffect(() => {
        const timer = setTimeout(onStep);
        return () => clearTimeout(timer);
    }, [step]);

    const [apiKey, setApiKey] = useState('');
    const [apiKeyBusy, setApiKeyBusy] = useState(false);
    const [apiKeyError, setApiKeyError] = useState('');

    async function createApiKey(): Promise<void> {
        if (apiKeyBusy) return;
        setApiKeyBusy(true);
        setApiKeyError('');
        try {
            const url = onWorkspace(storeApiKey(workspace.slug)).url;
            const response = await fetch(url, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({ name: 'Provisioning', access: 'write' }),
            });
            await failIfBad(response);
            const result = await response.json();
            setApiKey(result.secret);
            track('welcome_api_key_created');
        } catch (cause) {
            setApiKeyError(errorMessage(cause, trans('Could not make a key.')));
        } finally {
            setApiKeyBusy(false);
        }
    }

    const apiSnippet = `curl -X POST ${apiUrl} \\\n  -H "Authorization: Bearer ${apiKey || 'sos_your_key'}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"expiresInMinutes": 60}'`;

    const [copied, setCopied] = useState<'command' | 'snippet' | null>(null);

    async function copy(which: 'command' | 'snippet'): Promise<void> {
        setCopied(which);
        try {
            await navigator.clipboard.writeText(which === 'command' ? command : apiSnippet);
            track('welcome_command_copied', { method });
        } catch {
            setCopied(null);
            setFailure(trans('Could not copy. Select it and copy it by hand.'));
            return;
        }
        window.setTimeout(() => setCopied(null), 1500);
    }

    // ---- finishing --------------------------------------------------------------

    const [leaving, setLeaving] = useState<'skip' | 'finish' | null>(null);

    function finish(skipped: boolean): void {
        if (leaving) return;
        setLeaving(skipped && step !== 'connect' ? 'skip' : 'finish');
        stopPolling();
        track(skipped ? 'welcome_skipped' : 'welcome_finished', { step, connected });
        router.post(onWorkspace(welcomeRoutes.finish(workspace.slug)).url, { skipped_at: skipped ? step : null }, { onFinish: () => setLeaving(null) });
    }

    function signOut(): void {
        stopPolling();
        router.post(logout().url);
    }

    const onMount = useEffectEvent(() => track('welcome_viewed', { step }));
    useEffect(() => {
        const timer = setTimeout(onMount);
        return () => clearTimeout(timer);
    }, []);

    // The page is drawn on the navy, whatever the dashboard's theme.
    useEffect(() => {
        updateTheme('dark');
        return () => {
            let stored: Appearance | null = null;
            try {
                stored = localStorage.getItem('appearance') as Appearance | null;
            } catch {}
            updateTheme(stored ?? 'system');
        };
    }, []);

    const copyButton = (which: 'command' | 'snippet', disabled = false) => (
        <button type="button" className="wl-btn wl-btn-secondary wl-btn-sm" disabled={disabled} onClick={() => void copy(which)}>
            {copied === which ? <Check className="size-3.5 text-(--wl-ok)" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
            {copied === which ? trans('Copied') : trans('Copy')}
        </button>
    );

    const failed = failure ? (
        <p role="alert" className="wl-alert">
            {failure}
        </p>
    ) : null;

    const continueButton = (
        <button type="submit" className="wl-btn wl-btn-primary mt-6 w-full" disabled={busy}>
            {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : null}
            {busy ? trans('Saving…') : trans('Continue')}
        </button>
    );

    const skipButton = (
        <button type="button" className="wl-quiet" disabled={leaving !== null} onClick={() => finish(true)}>
            {trans('Skip for now')}
        </button>
    );

    const backButton = (to: Step) => (
        <button type="button" className="wl-quiet" onClick={() => show(to)}>
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            {trans('Back')}
        </button>
    );

    return (
        <>
            <Head title={trans('Welcome')} />
            <div className="welcome flex min-h-svh font-ui text-white antialiased">
                <div className="flex min-w-0 flex-1 flex-col px-5 pt-6 pb-8 sm:px-8 sm:pt-7">
                    <header className="flex items-center justify-between gap-4">
                        <span className="flex items-center gap-[9px] text-white">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src="/images/landing/serveros-logo.svg" alt="" className="size-[20px] object-contain" />
                            <span className="text-[19px]/[22px] font-semibold tracking-[-0.03em]">ServerOS</span>
                        </span>
                        <button type="button" className="wl-quiet" onClick={signOut}>
                            {trans('Sign out')}
                        </button>
                    </header>

                    <main className="flex flex-1 flex-col items-center justify-center py-14">
                        <div className="w-full max-w-[400px]">
                            {/* Where they are: the workspace, and this step out of three */}
                            <div className="mb-8">
                                <div className="flex items-center justify-between gap-3 text-[12px]/4 text-(--wl-muted)">
                                    <span className="min-w-0 truncate">
                                        {settingUp[0]}
                                        <span className="text-white">{workspace.name}</span>
                                        {settingUp[1]}
                                    </span>
                                    <span className="shrink-0 tabular-nums">
                                        {trans('Step :step of :total', { step: String(stepIndex + 1), total: String(steps.length) })}
                                    </span>
                                </div>
                                <div className="mt-2.5 flex gap-1.5" aria-hidden="true">
                                    {steps.map((name, index) => (
                                        <span key={name} className="wl-bar" data-on={index <= stepIndex || undefined} />
                                    ))}
                                </div>
                            </div>

                            {step === 'about' ? (
                                /* 1. What they run */
                                <section key="about" aria-labelledby="wl-about">
                                    <h1 id="wl-about" className="wl-title">
                                        {trans('What are you running?')}
                                    </h1>
                                    <p className="wl-lede">{trans('We’ll set ServerOS up to match. You can change it later.')}</p>
                                    {failed}

                                    <form className="mt-6" noValidate onSubmit={saveAbout}>
                                        <fieldset className="wl-card">
                                            <legend className="sr-only">{trans('What are you running?')}</legend>
                                            {segments.map((option) => (
                                                <label key={option.key} className="wl-option">
                                                    <input
                                                        type="radio"
                                                        name="segment"
                                                        value={option.key}
                                                        checked={segment === option.key}
                                                        onChange={() => pickSegment(option.key)}
                                                        className="sr-only"
                                                    />
                                                    <span className="wl-icon">
                                                        <option.icon className="size-4" aria-hidden="true" />
                                                    </span>
                                                    <span className="min-w-0 flex-1">
                                                        <span className="wl-row-title">{option.title}</span>
                                                        <span className="wl-row-body">{option.body}</span>
                                                    </span>
                                                    <span className="wl-radio" aria-hidden="true" />
                                                </label>
                                            ))}
                                        </fieldset>

                                        <div className="wl-card mt-3">
                                            <div className="wl-row" role="radiogroup" aria-labelledby="wl-servers">
                                                <span id="wl-servers" className="text-[13px]/5 text-(--wl-soft)">
                                                    {trans('How many servers')}
                                                </span>
                                                <div className="wl-seg">
                                                    {serverBands.map((band) => (
                                                        <label key={band}>
                                                            <input
                                                                type="radio"
                                                                name="servers"
                                                                value={band}
                                                                checked={servers === band}
                                                                onChange={() => {
                                                                    setServers(band);
                                                                    setMissing(null);
                                                                }}
                                                                className="sr-only"
                                                            />
                                                            {band.replace('-', '–')}
                                                        </label>
                                                    ))}
                                                </div>
                                            </div>
                                            <div className="wl-row" role="radiogroup" aria-labelledby="wl-team">
                                                <span id="wl-team" className="text-[13px]/5 text-(--wl-soft)">
                                                    {trans('Who’ll use it')}
                                                </span>
                                                <div className="wl-seg">
                                                    {[false, true].map((value) => (
                                                        <label key={String(value)}>
                                                            <input
                                                                type="radio"
                                                                name="team"
                                                                value={String(value)}
                                                                checked={team === value}
                                                                onChange={() => {
                                                                    setTeam(value);
                                                                    setMissing(null);
                                                                }}
                                                                className="sr-only"
                                                            />
                                                            {value ? trans('A team') : trans('Just me')}
                                                        </label>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>

                                        {missing ? (
                                            <p role="alert" className="mt-3 text-[12px]/4 text-(--wl-danger)">
                                                {missing}
                                            </p>
                                        ) : null}
                                        {continueButton}
                                    </form>
                                    <p className="mt-5 text-center">{skipButton}</p>
                                </section>
                            ) : step === 'control' ? (
                                /* 2. What ServerOS should do */
                                <section key="control" aria-labelledby="wl-control">
                                    <h1 id="wl-control" className="wl-title">
                                        {trans('What should ServerOS do?')}
                                    </h1>
                                    <p className="wl-lede">{trans('Every server you connect follows these. You can change them in Settings.')}</p>
                                    {failed}

                                    <form className="mt-6" noValidate onSubmit={saveControl}>
                                        <div className="wl-card">
                                            {switches.map((item) => (
                                                <label key={item.key} className="wl-row wl-row-switch cursor-pointer">
                                                    <span className="min-w-0">
                                                        <span className="wl-row-title">{item.title}</span>
                                                        <span className="wl-row-body">{item.body}</span>
                                                    </span>
                                                    <input
                                                        type="checkbox"
                                                        role="switch"
                                                        className="wl-switch"
                                                        checked={Boolean(control[item.key])}
                                                        onChange={(event) => {
                                                            const on = event.target.checked;
                                                            setControl((current) => ({ ...current, [item.key]: on }));
                                                        }}
                                                    />
                                                </label>
                                            ))}
                                        </div>
                                        <p className="mt-3 flex items-start gap-2 text-[12px]/4 text-(--wl-muted)">
                                            <LockKeyhole className="mt-px size-3.5 shrink-0" aria-hidden="true" />
                                            {trans('Health checks are always on. Files and database contents never leave your server.')}
                                        </p>

                                        {continueButton}
                                    </form>
                                    <div className="mt-5 flex items-center justify-between gap-3">
                                        {backButton('about')}
                                        {skipButton}
                                    </div>
                                </section>
                            ) : (
                                /* 3. Connect a server */
                                <section key="connect" aria-labelledby="wl-connect">
                                    <h1 id="wl-connect" className="wl-title">
                                        {trans('Connect your first server')}
                                    </h1>
                                    <p className="wl-lede">{trans('Run this on the server as root. The first scan only reads, so nothing restarts or changes.')}</p>
                                    {failed}

                                    {!canConnect ? (
                                        <p className="mt-6 rounded-lg bg-[#f5a524]/10 px-3 py-2.5 text-[13px]/5 text-[#f5c46b]">
                                            {trans('Connecting servers isn’t available just yet. You can do it from Machines later.')}
                                        </p>
                                    ) : (
                                        <div className="mt-6">
                                            <div className="wl-seg wl-seg-full" role="radiogroup" aria-label={trans('How to connect')}>
                                                {(['command', 'api'] as const).map((value) => (
                                                    <label key={value}>
                                                        <input
                                                            type="radio"
                                                            name="method"
                                                            value={value}
                                                            checked={method === value}
                                                            onChange={() => setMethod(value)}
                                                            className="sr-only"
                                                        />
                                                        {value === 'command' ? trans('One command') : trans('Provisioning API')}
                                                    </label>
                                                ))}
                                            </div>

                                            {method === 'command' ? (
                                                /* One command */
                                                <div className="mt-3">
                                                    {commandError ? (
                                                        <div className="wl-alert mt-0! flex items-start gap-3" role="alert">
                                                            <span className="min-w-0 flex-1">{commandError}</span>
                                                            <button type="button" className="wl-btn wl-btn-secondary wl-btn-sm" onClick={() => void createCommand()}>
                                                                {trans('Try again')}
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <div className="wl-well">
                                                            <div className="px-3.5 py-3 [&_code]:text-[11.5px]/[19px]">
                                                                {command ? (
                                                                    <ShellCommand command={command} />
                                                                ) : (
                                                                    <code className="block font-ui-mono text-[11.5px]/[19px] text-(--wl-muted)">{trans('Making your command…')}</code>
                                                                )}
                                                            </div>
                                                            <div className="wl-well-foot">
                                                                <span className="text-[12px]/4 text-(--wl-muted) tabular-nums">{expiry()}</span>
                                                                {copyButton('command', !command)}
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            ) : (
                                                /* Provisioning API */
                                                <div className="mt-3">
                                                    <div className="wl-card flex items-center gap-3 px-3.5 py-3">
                                                        <p className={cn('min-w-0 flex-1 text-[12px]/4', apiKey ? 'text-(--wl-ok)' : apiKeyError ? 'text-(--wl-danger)' : 'text-(--wl-muted)')}>
                                                            {apiKey
                                                                ? trans('Key added below. Copy it now: it won’t be shown again.')
                                                                : apiKeyError || trans('Your provisioning script needs an API key to add servers.')}
                                                        </p>
                                                        {!apiKey ? (
                                                            <button type="button" className="wl-btn wl-btn-secondary wl-btn-sm" disabled={apiKeyBusy} onClick={() => void createApiKey()}>
                                                                {apiKeyBusy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                                                                {apiKeyBusy ? trans('Making a key…') : trans('Create a key')}
                                                            </button>
                                                        ) : null}
                                                    </div>
                                                    <div className="wl-well mt-2">
                                                        <pre className="px-3.5 py-3 font-ui-mono text-[11.5px]/[19px] [overflow-wrap:anywhere] whitespace-pre-wrap text-(--wl-soft)">{apiSnippet}</pre>
                                                        <div className="wl-well-foot">
                                                            <span className="text-[12px]/4 text-(--wl-muted)">{trans('Each call gives a one-time token for one server.')}</span>
                                                            {copyButton('snippet')}
                                                        </div>
                                                    </div>
                                                    <p className="mt-3 text-[12px]/4">
                                                        <a href={docsUrl(page.props.docsUrl, '/guides/api')} target="_blank" rel="noopener" className="wl-link">
                                                            {trans('Read the API guide')}
                                                        </a>
                                                    </p>
                                                </div>
                                            )}

                                            {/* How it's going: the server joining, then what it finds */}
                                            {!commandError ? (
                                                <ol className="wl-card mt-4" aria-live="polite">
                                                    {[joinStage(), findStage()].map((stage, index) => (
                                                        <li key={index} className="wl-stage" data-state={stage.state}>
                                                            <span className="wl-dot" aria-hidden="true">
                                                                {stage.state === 'wait' ? (
                                                                    <LoaderCircle className="size-4 animate-spin" />
                                                                ) : stage.state === 'done' ? (
                                                                    <Check className="size-3" strokeWidth={3} />
                                                                ) : null}
                                                            </span>
                                                            <span className="min-w-0 flex-1">
                                                                <span className="wl-row-title text-inherit!">{stage.title}</span>
                                                                <span className="wl-row-body">{stage.body}</span>
                                                            </span>
                                                            {stage.state === 'expired' ? (
                                                                <button type="button" className="wl-btn wl-btn-secondary wl-btn-sm" onClick={() => void createCommand()}>
                                                                    {trans('Get a new one')}
                                                                </button>
                                                            ) : null}
                                                        </li>
                                                    ))}
                                                </ol>
                                            ) : null}

                                            {!connected ? <ExtensionSlot name="welcome/Welcome/connect" parts={slotParts} /> : null}
                                        </div>
                                    )}

                                    <button
                                        type="button"
                                        className={cn('wl-btn mt-6 w-full', connected ? 'wl-btn-primary' : 'wl-btn-secondary')}
                                        disabled={leaving !== null}
                                        onClick={() => finish(!connected)}
                                    >
                                        {leaving === 'finish' ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : null}
                                        {leaving === 'finish' ? trans('One moment…') : connected ? trans('Open dashboard') : trans('I’ll do this later')}
                                    </button>
                                    <div className="mt-5">{backButton('control')}</div>
                                </section>
                            )}
                        </div>
                    </main>
                </div>

                <WelcomeBand className="hidden lg:block">
                    {shots.map((shot) => (
                        <div key={shot.step} className="wl-shot" data-on={shot.step === step || undefined} style={{ width: `${shot.shown}px` }}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={shot.src} alt="" loading="lazy" decoding="async" />
                        </div>
                    ))}
                </WelcomeBand>
            </div>
        </>
    );
}
