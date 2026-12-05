/** resources/js/pages/welcome/Welcome.vue */
import { ArrowRight, Check, Copy, LockKeyhole } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import PolicySends from '@/ui/components/machines/PolicySends';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { updateTheme } from '@/ui/composables/useAppearance';
import type { Appearance } from '@/ui/composables/useAppearance';
import { track } from '@/ui/lib/analytics';
import { appButtonClasses } from '@/ui/lib/appButton';
import { bloom, grain } from '@/ui/lib/brand';
import { docsUrl } from '@/ui/lib/docs';
import { errorMessage, failIfBad } from '@/ui/lib/errors';
import { countdown } from '@/ui/lib/formatting';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import type { PolicySettings } from '@/ui/lib/machinePolicies';
import { shake } from '@/ui/lib/shake';
import { SolarBriefcase, SolarCode, SolarEye, SolarServer } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { trialCardsCopy } from '@/ui/lib/trialCards';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import { status as connectStatus } from '@/ui/routes/workspace/machines/connect';
import settingsRoutes from '@/ui/routes/workspace/settings';
import { store as storeApiKey } from '@/ui/routes/workspace/settings/api/keys';
import welcomeRoutes from '@/ui/routes/workspace/welcome';
import type { SharedProps, Workspace } from '@/ui/types';

type Segment = 'own' | 'agency' | 'hosting' | 'exploring';
type Servers = '1' | '2-5' | '6-20' | '20+';
type PlanKey = 'starter' | 'pro' | 'business';
type Interval = 'monthly' | 'annual';
type Step = 'about' | 'control' | 'plan' | 'connect';

type PlanEntry = {
    key: PlanKey;
    label: string;
    monthly: number | null;
    annual: number | null;
    machines: number | null;
};

type Props = {
    workspace: Workspace;
    answers: {
        segment: Segment | null;
        servers: Servers | null;
        team: boolean | null;
        plan: PlanKey | null;
        interval: Interval;
        control: PolicySettings | null;
    };
    presets: Record<Segment, PolicySettings>;
    recommended: PlanKey;
    plans: PlanEntry[];
    trialDays: number;
    cardRequired: boolean;
    cardTrialDays: number;
    cardVerifyUrl: string | null;
    currency: string;
    canConnect: boolean;
    apiUrl: string;
    choosePlan: boolean;
};

type ConnectState = 'waiting' | 'expired' | 'enrolled' | 'connected' | 'discovered';

type QuickSwitchKey = 'discovery' | 'logs' | 'security_watch' | 'error_reports';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

const serverBands: Servers[] = ['1', '2-5', '6-20', '20+'];

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

async function postJson(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
    const response = await fetch(url, {
        method: 'POST',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-CSRF-TOKEN': csrf(),
        },
        body: JSON.stringify(body),
    });
    await failIfBad(response);

    return await response.json().catch(() => ({}));
}

export default function Welcome(props: Props) {
    const { workspace, answers, presets, recommended, plans, trialDays, cardRequired, cardTrialDays, cardVerifyUrl, currency, canConnect, apiUrl } = props;
    const page = usePage<SharedProps>();

    const apiSettingsHref = onWorkspace(settingsRoutes.api(workspace.slug)).url;

    const choosePlan = props.choosePlan;
    const steps: Step[] = choosePlan ? ['about', 'control', 'plan', 'connect'] : ['about', 'control', 'connect'];
    const [step, setStep] = useState<Step>(() =>
        answers.segment === null ? 'about' : answers.control === null ? 'control' : choosePlan && (answers.plan === null || cardRequired) ? 'plan' : 'connect',
    );
    const stepNumber = steps.indexOf(step) + 1;

    const segments: { key: Segment; icon: ComponentType<{ className?: string }>; title: string; body: string }[] = [
        { key: 'own', icon: SolarCode, title: trans('My own apps and sites'), body: trans('A product, side projects or a company’s servers') },
        { key: 'agency', icon: SolarBriefcase, title: trans('Client sites'), body: trans('An agency or freelancer looking after clients') },
        { key: 'hosting', icon: SolarServer, title: trans('Hosting for customers'), body: trans('VPS, game servers or web hosting you sell') },
        { key: 'exploring', icon: SolarEye, title: trans('Just looking around'), body: trans('Trying it out on a test server') },
    ];

    const [segment, setSegment] = useState<Segment | null>(answers.segment);
    const [servers, setServers] = useState<Servers | null>(answers.servers);
    const [team, setTeam] = useState<boolean | null>(answers.team);
    const aboutReady = segment !== null && servers !== null && team !== null;

    const [busy, setBusy] = useState(false);

    const segmentGroup = useRef<HTMLDivElement>(null);
    const serversGroup = useRef<HTMLDivElement>(null);
    const teamGroup = useRef<HTMLDivElement>(null);

    const [aboutTried, setAboutTried] = useState(false);

    const [controlChosen, setControlChosen] = useState(answers.control !== null);
    const [control, setControlState] = useState<PolicySettings>(() => ({
        ...(answers.control ?? presets[answers.segment ?? 'own'] ?? presets.own),
    }));

    const [plan, setPlan] = useState<PlanKey>(answers.plan ?? recommended);
    const [interval, setInterval_] = useState<Interval>(answers.interval);

    function continueAbout(): void {
        if (busy) return;
        if (!aboutReady) {
            setAboutTried(true);
            shake(segment === null ? segmentGroup.current : servers === null ? serversGroup.current : teamGroup.current);
            return;
        }
        saveAbout();
    }

    function saveAbout(): void {
        if (!aboutReady || busy) return;
        setBusy(true);
        router.post(
            onWorkspace(welcomeRoutes.about(workspace.slug)).url,
            { segment, servers, team },
            {
                preserveScroll: true,
                preserveState: true,
                onSuccess: (page) => {
                    track('welcome_step_completed', { step: 'about', segment, servers, team });
                    // The server recommends again from the new answers; `recommended` is from before.
                    setPlan((page.props.recommended as PlanKey | undefined) ?? recommended);
                    if (!controlChosen && segment) {
                        setControlState({ ...presets[segment] });
                    }
                    setStep('control');
                },
                onFinish: () => setBusy(false),
            },
        );
    }

    const quickSwitches: { key: QuickSwitchKey; title: string; body: string }[] = [
        { key: 'discovery', title: trans('Find what’s running'), body: trans('Apps, sites and databases already on your servers.') },
        { key: 'logs', title: trans('Collect logs'), body: trans('Your services’ logs, searchable in one place.') },
        { key: 'security_watch', title: trans('Security checks'), body: trans('SSH settings, failed sign-ins and security updates.') },
        { key: 'error_reports', title: trans('Error reports'), body: trans('Daemon crashes, sent to us with secrets removed.') },
    ];

    function setControl(key: QuickSwitchKey, value: boolean): void {
        setControlState((current) => ({ ...current, [key]: value }));
    }

    function saveControl(): void {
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
                    setControlChosen(true);
                    setStep(choosePlan ? 'plan' : 'connect');
                },
                onFinish: () => setBusy(false),
            },
        );
    }

    const hasPrices = plans.some((entry) => entry.monthly !== null || entry.annual !== null);

    function price(entry: PlanEntry): string | null {
        const minor = interval === 'annual' ? entry.annual : entry.monthly;
        if (minor === null) return null;

        return new Intl.NumberFormat('en-GB', {
            style: 'currency',
            currency,
            minimumFractionDigits: 0,
            maximumFractionDigits: 2,
        }).format(minor / 100);
    }

    function machines(entry: PlanEntry): string {
        if (entry.machines === null) return trans('Unlimited machines');
        if (entry.machines === 1) return trans('1 machine');

        return trans('Up to :count machines', { count: String(entry.machines) });
    }

    const chosenLabel = plans.find((entry) => entry.key === plan)?.label ?? '';

    function savePlan(): void {
        if (busy) return;
        setBusy(true);
        router.post(
            onWorkspace(welcomeRoutes.plan(workspace.slug)).url,
            { plan, interval },
            {
                preserveScroll: true,
                preserveState: true,
                onSuccess: () => {
                    track('welcome_step_completed', { step: 'plan', plan, recommended, interval });
                    setStep('connect');
                },
                onFinish: () => setBusy(false),
            },
        );
    }

    const [cardError, setCardError] = useState<string | null>(null);
    const [cardMessage, setCardMessage] = useState<string | null>(null);

    async function addCard(): Promise<void> {
        if (busy) return;
        setBusy(true);
        setCardError(null);
        track('welcome_card_started', { plan, interval });
        try {
            const data = await postJson(onWorkspace(welcomeRoutes.card(workspace.slug)).url, { plan, interval });
            if (typeof data.checkoutUrl !== 'string') {
                throw new Error(trans('Something went wrong. Please try again.'));
            }
            window.location.href = data.checkoutUrl;
        } catch (error) {
            setCardError(errorMessage(error));
            setBusy(false);
        }
    }

    const checkCardReturn = useEffectEvent(async (): Promise<void> => {
        const params = new URLSearchParams(window.location.search);
        if (!cardRequired || !cardVerifyUrl || !params.has('checkout')) return;
        const subscriptionId = params.get('subscription_id');
        window.history.replaceState({}, '', window.location.pathname);
        if (!subscriptionId) return;

        setCardMessage(trans(trialCardsCopy.checking));
        try {
            const data = await postJson(cardVerifyUrl, { subscription_id: subscriptionId });
            if (data.verified === true) {
                track('welcome_step_completed', { step: 'plan', card: true });
                router.reload({
                    onFinish: () => {
                        setCardMessage(null);
                        setStep('connect');
                    },
                });
            } else {
                setCardMessage(trans(trialCardsCopy.pending));
            }
        } catch (error) {
            setCardMessage(null);
            setCardError(errorMessage(error));
        }
    });

    const [method, setMethod] = useState<'command' | 'api'>(answers.segment === 'hosting' || answers.servers === '20+' ? 'api' : 'command');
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

    const connected = ['enrolled', 'connected', 'discovered'].includes(connectState);

    const timeLeft = expiresAt === null ? '' : countdown(expiresAt - now);

    async function poll(): Promise<void> {
        if (enrolmentId.current === null) return;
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
            changeConnectState(result.state);
            setMachineName(result.machineName);
            setServiceCount(result.services);
            setDiscovery(result.discovery ?? true);
            if (result.state !== before && result.state !== 'waiting') {
                track('welcome_connect_state', { state: result.state });
            }
            if (result.state === 'expired' || result.state === 'discovered') {
                stopPolling();
            }
        } catch {}
    }

    async function createCommand(): Promise<void> {
        if (!canConnect) return;
        setCommandError('');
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
                    'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
                },
                body: JSON.stringify({ replace: true }),
            });
            await failIfBad(response);
            const result = await response.json();
            setCommand(result.command);
            enrolmentId.current = result.enrolmentId;
            setExpiresAt(Date.parse(result.expiresAt));
            poller.current = setInterval(() => void poll(), 4000);
            clock.current = setInterval(() => setNow(Date.now()), 1000);
        } catch (cause) {
            setCommandError(errorMessage(cause, trans('Could not create an install command.')));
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

    async function copy(text: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            toast.success(trans('Copied'));
            track('welcome_command_copied', { method });
        } catch {
            toast.error(trans('Could not copy. Select it and copy it by hand.'));
        }
    }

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
                    'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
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

    const [confirmingSkip, setConfirmingSkip] = useState(false);

    function finish(skipped: boolean): void {
        if (busy) return;
        setBusy(true);
        stopPolling();
        track(skipped ? 'welcome_skipped' : 'welcome_finished', { step, connected });
        router.post(onWorkspace(welcomeRoutes.finish(workspace.slug)).url, { skipped_at: skipped ? step : null }, { onFinish: () => setBusy(false) });
    }

    const onMount = useEffectEvent(() => {
        track('welcome_viewed', { step });
        void checkCardReturn();
    });
    useEffect(() => {
        const timer = setTimeout(onMount);
        updateTheme('light');
        return () => {
            clearTimeout(timer);
            let stored: Appearance | null = null;
            try {
                stored = localStorage.getItem('appearance') as Appearance | null;
            } catch {}
            updateTheme(stored ?? 'system');
        };
    }, []);

    const segmentButton = 'flex-1 cursor-pointer justify-center px-0! text-[13px]!';
    const connectedName = machineName ?? trans('Your server');

    return (
        <>
            <Head title={trans('Welcome')} />
            <div className="marketing-page ds-root relative isolate flex min-h-svh flex-col overflow-hidden bg-(--ds-frame) font-ui text-(--ds-text) antialiased">
                <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[78svh] min-h-[560px] mask-[linear-gradient(black_0%,black_55%,rgb(0_0_0/0.55)_78%,transparent)]"
                    style={{ backgroundImage: bloom }}
                >
                    <div className="absolute inset-0 opacity-[0.05]" style={{ backgroundImage: grain }} />
                </div>

                <main className="flex grow items-center justify-center px-4 py-12">
                    <div className="cs-rise w-full max-w-[460px]">
                        <span className="mx-auto mb-7 flex w-fit items-center gap-2.5 text-white">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src="/images/landing/serveros-logo.svg" alt="" className="size-[22px] object-contain" />
                            <span className="text-[19px]/6 font-semibold tracking-[-0.025em]">ServerOS</span>
                        </span>
                        <div className="ds-modal workspace-panel overflow-hidden rounded-[12px]! p-8 shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_2px_4px_rgb(0_0_0/0.04),0_24px_48px_-16px_rgb(2_16_56/0.35)]!">
                            <div className="mb-6 flex items-center gap-1.5">
                                {steps.map((name, index) => (
                                    <span
                                        key={name}
                                        className={cn('h-[3px] flex-1 rounded-full transition-colors duration-300', index < stepNumber ? 'bg-(--ds-blue)' : 'bg-(--ds-border-strong)')}
                                    />
                                ))}
                                <span className="pl-1.5 text-[12.5px]/4 whitespace-nowrap text-(--ds-text-muted)">
                                    {trans('Step :step of :total', { step: String(stepNumber), total: String(steps.length) })}
                                </span>
                            </div>

                            {step === 'about' ? (
                                <div className="flex flex-col gap-6">
                                    <div className="flex flex-col gap-1.5">
                                        <h1 className="text-[22px]/7 font-medium tracking-[-0.02em]">{trans('What are you running?')}</h1>
                                        <p className="text-[14px]/5 text-(--ds-text-muted)">{trans('We’ll set ServerOS up to match. You can change this later.')}</p>
                                    </div>

                                    <div
                                        ref={segmentGroup}
                                        className="ds-segments w-full! flex-col! gap-0.5! p-0.5!"
                                        data-invalid={aboutTried && segment === null ? 'true' : undefined}
                                        role="group"
                                        aria-label={trans('What are you running?')}
                                    >
                                        {segments.map((option) => (
                                            <button
                                                key={option.key}
                                                type="button"
                                                className={cn('cursor-pointer gap-3 py-2! pr-3.5! pl-2! text-left', focusRing)}
                                                aria-pressed={segment === option.key}
                                                onClick={() => setSegment(option.key)}
                                            >
                                                <span className="ds-icon-chip size-9! rounded-[10px]!">
                                                    <option.icon className={cn('size-5', segment === option.key ? 'text-(--ds-blue)' : 'text-(--ds-text-muted)')} />
                                                </span>
                                                <span className="flex grow flex-col">
                                                    <span className="text-[14px]/5">{option.title}</span>
                                                    <span className="text-[13px]/4.5 font-normal tracking-normal text-(--ds-text-muted)">{option.body}</span>
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                    {aboutTried && segment === null ? (
                                        <p role="alert" className="so-field-error -mt-4">
                                            {trans('Choose one.')}
                                        </p>
                                    ) : null}

                                    <div className="flex gap-3">
                                        <div className="flex flex-[1.4] flex-col gap-1.5">
                                            <span className="text-[13px]/4.5 font-medium text-(--ds-text-secondary)">{trans('Servers')}</span>
                                            <div
                                                ref={serversGroup}
                                                className="ds-segments w-full!"
                                                data-invalid={aboutTried && servers === null ? 'true' : undefined}
                                                role="group"
                                                aria-label={trans('Servers')}
                                            >
                                                {serverBands.map((band) => (
                                                    <button key={band} type="button" className={cn(segmentButton, focusRing)} aria-pressed={servers === band} onClick={() => setServers(band)}>
                                                        {band}
                                                    </button>
                                                ))}
                                            </div>
                                            {aboutTried && servers === null ? (
                                                <p role="alert" className="so-field-error">
                                                    {trans('Choose one.')}
                                                </p>
                                            ) : null}
                                        </div>
                                        <div className="flex flex-1 flex-col gap-1.5">
                                            <span className="text-[13px]/4.5 font-medium text-(--ds-text-secondary)">{trans('Who’ll use it')}</span>
                                            <div
                                                ref={teamGroup}
                                                className="ds-segments w-full!"
                                                data-invalid={aboutTried && team === null ? 'true' : undefined}
                                                role="group"
                                                aria-label={trans('Who’ll use it')}
                                            >
                                                <button type="button" className={cn(segmentButton, focusRing)} aria-pressed={team === false} onClick={() => setTeam(false)}>
                                                    {trans('Just me')}
                                                </button>
                                                <button type="button" className={cn(segmentButton, focusRing)} aria-pressed={team === true} onClick={() => setTeam(true)}>
                                                    {trans('A team')}
                                                </button>
                                            </div>
                                            {aboutTried && team === null ? (
                                                <p role="alert" className="so-field-error">
                                                    {trans('Choose one.')}
                                                </p>
                                            ) : null}
                                        </div>
                                    </div>

                                    <button
                                        type="button"
                                        className={appButtonClasses(
                                            'primary',
                                            'md',
                                            'h-9 w-full justify-center aria-disabled:pointer-events-auto! aria-disabled:cursor-default! aria-disabled:active:scale-100!',
                                        )}
                                        aria-disabled={!aboutReady || undefined}
                                        disabled={busy}
                                        onClick={continueAbout}
                                    >
                                        {trans('Continue')}
                                    </button>
                                </div>
                            ) : step === 'control' ? (
                                <div className="flex flex-col gap-6">
                                    <div className="flex flex-col gap-1.5">
                                        <h1 className="text-[22px]/7 font-medium tracking-[-0.02em]">{trans('What should ServerOS do?')}</h1>
                                        <p className="text-[14px]/5 text-(--ds-text-muted)">
                                            {trans('Every server you connect follows these. You can change them, and more, in Settings any time.')}
                                        </p>
                                    </div>

                                    <div className="flex flex-col gap-3">
                                        <div className="divide-y divide-(--ds-divider) overflow-hidden rounded-[10px] border border-(--ds-border) bg-(--ds-panel)">
                                            {quickSwitches.map((item) => (
                                                <div key={item.key} className="flex items-center gap-4 px-3.5 py-3">
                                                    <div className="flex grow flex-col">
                                                        <span className="text-[14px]/5 font-medium text-(--ds-text)">{item.title}</span>
                                                        <span className="text-[13px]/4.5 text-(--ds-text-muted)">{item.body}</span>
                                                    </div>
                                                    <ToggleSwitch value={control[item.key]} label={item.title} onValueChange={(value) => setControl(item.key, value)} />
                                                </div>
                                            ))}
                                        </div>
                                        <p className="flex items-center gap-2 text-[13px]/4.5 text-(--ds-text-muted)">
                                            <LockKeyhole className="size-3.5 shrink-0" strokeWidth={2} />
                                            {trans('Health checks are always on. Files and database contents never leave your server.')}
                                        </p>
                                    </div>

                                    <div className="flex gap-2">
                                        <button type="button" className={appButtonClasses('secondary', 'md', 'h-9')} onClick={() => setStep('about')}>
                                            {trans('Back')}
                                        </button>
                                        <button type="button" className={appButtonClasses('primary', 'md', 'h-9 grow justify-center')} disabled={busy} onClick={saveControl}>
                                            {trans('Continue')}
                                        </button>
                                    </div>
                                </div>
                            ) : step === 'plan' ? (
                                <div className="flex flex-col gap-6">
                                    <div className="flex flex-col gap-1.5">
                                        <h1 className="text-[22px]/7 font-medium tracking-[-0.02em]">{trans('Your plan')}</h1>
                                        <p className="text-[14px]/5 text-(--ds-text-muted)">
                                            {cardRequired
                                                ? trans(
                                                      'We’d start you on :plan. Add a card to try it free for :days days. We’ll email you before it’s charged, and you can cancel any time before then.',
                                                      {
                                                          plan: plans.find((entry) => entry.key === recommended)?.label ?? '',
                                                          days: String(cardTrialDays),
                                                      },
                                                  )
                                                : trans('We’d start you on :plan. Try it free for :days days, no card needed.', {
                                                      plan: plans.find((entry) => entry.key === recommended)?.label ?? '',
                                                      days: String(trialDays),
                                                  })}
                                        </p>
                                    </div>

                                    <div className="flex flex-col gap-3">
                                        {hasPrices ? (
                                            <div className="ds-segments w-full!" role="group" aria-label={trans('Billing period')}>
                                                <button type="button" className={cn(segmentButton, focusRing)} aria-pressed={interval === 'monthly'} onClick={() => setInterval_('monthly')}>
                                                    {trans('Monthly')}
                                                </button>
                                                <button
                                                    type="button"
                                                    className={cn('flex-1 cursor-pointer justify-center gap-1.5 px-0! text-[13px]!', focusRing)}
                                                    aria-pressed={interval === 'annual'}
                                                    onClick={() => setInterval_('annual')}
                                                >
                                                    {trans('Yearly')}
                                                    <span className="text-(--ds-green)">{trans('2 months free')}</span>
                                                </button>
                                            </div>
                                        ) : null}

                                        <div className="ds-segments w-full! flex-col! gap-0.5! p-0.5!" role="group" aria-label={trans('Your plan')}>
                                            {plans.map((entry) => {
                                                const amount = price(entry);
                                                return (
                                                    <button
                                                        key={entry.key}
                                                        type="button"
                                                        className={cn('cursor-pointer gap-3 px-3.5! py-2.5! text-left', focusRing)}
                                                        aria-pressed={plan === entry.key}
                                                        onClick={() => setPlan(entry.key)}
                                                    >
                                                        <span className="flex grow flex-col">
                                                            <span className="flex items-center gap-2">
                                                                <span className="text-[14px]/5">{entry.label}</span>
                                                                {entry.key === recommended ? (
                                                                    <span className="rounded-full bg-(--ds-blue-bg) px-1.75 py-px text-[11.5px]/4 font-medium tracking-normal text-(--ds-blue) ring-1 ring-(--ds-blue-border)">
                                                                        {trans('Recommended')}
                                                                    </span>
                                                                ) : null}
                                                            </span>
                                                            <span className="text-[13px]/4.5 font-normal tracking-normal text-(--ds-text-muted)">{machines(entry)}</span>
                                                        </span>
                                                        {amount !== null ? (
                                                            <span className="flex shrink-0 items-baseline gap-0.5 whitespace-nowrap">
                                                                <span className="text-[16px]/5 font-semibold text-(--ds-text) tabular-nums">{amount}</span>
                                                                <span className="text-[12.5px]/4 font-normal text-(--ds-text-faint)">{interval === 'annual' ? trans('/yr') : trans('/mo')}</span>
                                                            </span>
                                                        ) : null}
                                                    </button>
                                                );
                                            })}
                                        </div>

                                        {!cardRequired ? (
                                            <p className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-(--ds-border-strong) bg-(--ds-subtle) px-3 py-2 text-[13px]/4.5 text-(--ds-text-secondary)">
                                                {trans('Use')}
                                                <code className="rounded-[5px] border border-(--ds-border) bg-(--ds-panel) px-1.5 font-ui-mono text-[12px]/4 font-medium text-(--ds-text)">LAUNCH</code>
                                                {trans('for 10% off your first plan when you pay.')}
                                            </p>
                                        ) : null}
                                    </div>

                                    <div className="flex gap-2">
                                        <button type="button" className={appButtonClasses('secondary', 'md', 'h-9')} onClick={() => setStep('control')}>
                                            {trans('Back')}
                                        </button>
                                        <button
                                            type="button"
                                            className={appButtonClasses('primary', 'md', 'h-9 grow justify-center')}
                                            disabled={busy}
                                            onClick={() => (cardRequired ? void addCard() : savePlan())}
                                        >
                                            {cardRequired ? trans('Add a card and start my free trial') : trans('Start my free :plan trial', { plan: chosenLabel })}
                                        </button>
                                    </div>
                                    {cardMessage ? (
                                        <p role="status" className="text-[13px]/5 text-(--ds-text-muted)">
                                            {cardMessage}
                                        </p>
                                    ) : null}
                                    {cardError ? (
                                        <p role="alert" className="text-[13px]/5 text-(--ds-red)">
                                            {cardError}
                                        </p>
                                    ) : null}
                                </div>
                            ) : (
                                <div className="flex flex-col gap-6">
                                    <div className="flex flex-col gap-1.5">
                                        <h1 className="text-[22px]/7 font-medium tracking-[-0.02em]">{trans('Connect your first server')}</h1>
                                        <p className="text-[14px]/5 text-(--ds-text-muted)">
                                            {trans('Run this on the server as root. The first scan only reads, so nothing restarts and no config changes.')}
                                        </p>
                                    </div>

                                    <div className="flex flex-col gap-3">
                                        <div className="ds-segments w-full!" role="group" aria-label={trans('How to connect')}>
                                            <button type="button" className={cn(segmentButton, focusRing)} aria-pressed={method === 'command'} onClick={() => setMethod('command')}>
                                                {trans('One command')}
                                            </button>
                                            <button type="button" className={cn(segmentButton, focusRing)} aria-pressed={method === 'api'} onClick={() => setMethod('api')}>
                                                {trans('Provisioning API')}
                                            </button>
                                        </div>

                                        {method === 'command' ? (
                                            <>
                                                {!canConnect || commandError ? (
                                                    <p className="rounded-[10px] border border-(--ds-amber-border) bg-(--ds-amber-bg) px-3.5 py-3 text-[13px]/5 text-(--ds-amber-strong)">
                                                        {commandError || trans('Connecting servers isn’t available just yet. You can do it from Machines later.')}
                                                    </p>
                                                ) : (
                                                    <div className="flex flex-col overflow-hidden rounded-[10px] border border-(--ds-border) bg-(--ds-subtle)">
                                                        <div className="flex items-start gap-3 py-3 pr-3 pl-3.5">
                                                            <code className="grow font-ui-mono text-[12.5px]/5 break-all text-(--ds-text)">{command || trans('Making your command…')}</code>
                                                            <button type="button" className={appButtonClasses('secondary', 'sm', 'shrink-0')} disabled={!command} onClick={() => void copy(command)}>
                                                                <Copy className="size-3.5" />
                                                                {trans('Copy')}
                                                            </button>
                                                        </div>
                                                        <p className="border-t border-(--ds-divider) px-3.5 py-2 text-[12px]/4 text-(--ds-text-faint)">{trans('Works once, for 15 minutes.')}</p>
                                                    </div>
                                                )}

                                                {canConnect && !commandError ? (
                                                    <div
                                                        className={cn(
                                                            'flex items-center gap-2.5 rounded-[10px] border px-3.5 py-2.5',
                                                            connected
                                                                ? 'border-(--ds-green-border) bg-(--ds-green-bg)'
                                                                : connectState === 'expired'
                                                                  ? 'border-(--ds-border) bg-(--ds-subtle)'
                                                                  : 'border-(--ds-blue-border) bg-(--ds-blue-bg)',
                                                        )}
                                                        aria-live="polite"
                                                    >
                                                        {connected ? (
                                                            <>
                                                                <Check className="size-4 shrink-0 text-(--ds-green)" strokeWidth={2.4} />
                                                                <span className="grow text-[13px]/4.5 font-medium text-(--ds-green-strong)">
                                                                    {connectState === 'discovered' && !discovery
                                                                        ? trans(':name is connected.', { name: connectedName })
                                                                        : connectState === 'discovered'
                                                                          ? trans(':name is connected. Found :count services.', { name: connectedName, count: String(serviceCount) })
                                                                          : trans(':name is connected. Finding what’s running…', { name: connectedName })}
                                                                </span>
                                                            </>
                                                        ) : connectState === 'expired' ? (
                                                            <>
                                                                <span className="grow text-[13px]/4.5 text-(--ds-text-muted)">{trans('That command has expired.')}</span>
                                                                <button type="button" className={appButtonClasses('secondary', 'sm')} onClick={() => void createCommand()}>
                                                                    {trans('Get a new one')}
                                                                </button>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-(--ds-blue-border) border-t-(--ds-blue) motion-reduce:animate-none" />
                                                                <span className="grow text-[13px]/4.5 font-medium text-(--ds-blue)">{trans('Waiting for your server to connect…')}</span>
                                                                {timeLeft ? <span className="text-[12px]/4 text-(--ds-text-muted) tabular-nums">{trans(':time left', { time: timeLeft })}</span> : null}
                                                            </>
                                                        )}
                                                    </div>
                                                ) : null}
                                            </>
                                        ) : (
                                            <>
                                                {!apiKey ? (
                                                    <div className="flex items-center gap-3 rounded-[10px] border border-(--ds-border) bg-(--ds-panel) px-3.5 py-3">
                                                        <span className="flex grow flex-col">
                                                            <span className="text-[13.5px]/5 font-medium">{trans('First, an API key')}</span>
                                                            <span className="text-[12.5px]/[17px] text-(--ds-text-muted)">{apiKeyError || trans('Your provisioning script uses it to add servers.')}</span>
                                                        </span>
                                                        <button type="button" className={appButtonClasses('primary', 'sm', 'shrink-0')} disabled={apiKeyBusy} onClick={() => void createApiKey()}>
                                                            {trans('Create a key')}
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <p className="flex items-start gap-2 rounded-[10px] border border-(--ds-green-border) bg-(--ds-green-bg) px-3.5 py-2.5 text-[13px]/[18px] text-(--ds-green-strong)">
                                                        <Check className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.4} />
                                                        {trans('Key made and added below. Copy it now: it won’t be shown again.')}
                                                    </p>
                                                )}

                                                <div className="flex flex-col overflow-hidden rounded-[10px] border border-(--ds-border) bg-(--ds-subtle)">
                                                    <div className="flex items-start gap-3 py-3 pr-3 pl-3.5">
                                                        <pre className="grow font-ui-mono text-[12px]/5 [overflow-wrap:anywhere] whitespace-pre-wrap text-(--ds-text)">{apiSnippet}</pre>
                                                        <button type="button" className={appButtonClasses('secondary', 'sm', 'shrink-0')} onClick={() => void copy(apiSnippet)}>
                                                            <Copy className="size-3.5" />
                                                            {trans('Copy')}
                                                        </button>
                                                    </div>
                                                    <p className="border-t border-(--ds-divider) px-3.5 py-2 text-[12px]/4.5 text-(--ds-text-muted)">
                                                        {trans('Each call returns a one-time token for one new server.')}{' '}
                                                        <a href={apiSettingsHref} className="font-medium text-(--ds-text) underline decoration-(--ds-border-hover) underline-offset-2">
                                                            {trans('Your keys')}
                                                        </a>{' '}
                                                        ·{' '}
                                                        <a
                                                            href={docsUrl(page.props.docsUrl, '/guides/api')}
                                                            target="_blank"
                                                            rel="noopener"
                                                            className="font-medium text-(--ds-text) underline decoration-(--ds-border-hover) underline-offset-2"
                                                        >
                                                            {trans('Read the guide')}
                                                        </a>
                                                    </p>
                                                </div>
                                            </>
                                        )}

                                        <details className="rounded-[10px] border border-(--ds-border) bg-(--ds-subtle)">
                                            <summary className="cursor-pointer px-3.5 py-2.5 text-[13px]/5 font-medium text-(--ds-text-secondary)">{trans('What this server will send')}</summary>
                                            <div className="px-3 pb-3">
                                                <PolicySends settings={control} />
                                            </div>
                                        </details>
                                    </div>

                                    <div className="flex gap-2">
                                        <button type="button" className={appButtonClasses('secondary', 'md', 'h-9')} onClick={() => setStep(choosePlan ? 'plan' : 'control')}>
                                            {trans('Back')}
                                        </button>
                                        <button
                                            type="button"
                                            className={appButtonClasses(connected ? 'primary' : 'secondary', 'md', 'h-9 grow justify-center')}
                                            disabled={busy}
                                            onClick={() => finish(!connected)}
                                        >
                                            {connected ? trans('Open dashboard') : trans('I’ll do this later')}
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                        {!cardRequired ? (
                            <button
                                type="button"
                                className={cn('group mx-auto mt-5 flex cursor-pointer items-center gap-1.5 rounded-md text-[12.5px]/5 text-(--ds-text-muted) transition-colors hover:text-(--ds-text)', focusRing)}
                                onClick={() => setConfirmingSkip(true)}
                            >
                                {trans('Skip for now')}
                                <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" strokeWidth={2} />
                            </button>
                        ) : null}
                    </div>
                </main>

                {page.props.brand.company ? <footer className="py-6 text-center text-[12px]/4 text-(--ds-text-faint)">{`© ${new Date().getFullYear()} ${page.props.brand.company}.`}</footer> : null}

                <Dialog open={confirmingSkip} onOpenChange={setConfirmingSkip}>
                    <DialogContent className="workspace-panel ds-modal font-ui text-(--ds-text) sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle>{trans('Skip setting up?')}</DialogTitle>
                            <DialogDescription>
                                {trans('You can connect a server and choose a plan from your dashboard whenever you like. This takes about a minute.')}
                            </DialogDescription>
                        </DialogHeader>
                        <DialogFooter className="gap-2">
                            <button type="button" className={appButtonClasses('secondary', 'md', 'h-9')} disabled={busy} onClick={() => finish(true)}>
                                {trans('Skip')}
                            </button>
                            <button type="button" className={appButtonClasses('primary', 'md', 'h-9 justify-center')} onClick={() => setConfirmingSkip(false)}>
                                {trans('Keep going')}
                            </button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </div>
        </>
    );
}
