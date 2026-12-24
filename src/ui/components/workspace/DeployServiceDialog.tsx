/** resources/js/components/workspace/DeployServiceDialog.vue */
import { ArrowLeft, Check, LoaderCircle } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ClipboardEvent as ReactClipboardEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import AddressField from '@/ui/components/deploy/AddressField';
import { bareDomain } from '@/ui/components/deploy/address';
import type { AddressMode } from '@/ui/components/deploy/address';
import BuildFields from '@/ui/components/deploy/BuildFields';
import { buildPayload, changedCount, defaultHealth, emptyBuild, methodOf } from '@/ui/components/deploy/buildForm';
import type { BuildForm, BuildMethod, HealthForm } from '@/ui/components/deploy/buildForm';
import CategoryRail from '@/ui/components/deploy/CategoryRail';
import { OWN_CODE, RAIL, SECTION_ORDER, featuredRank, isSshRepository, looksLikeRepository, repositoryLabel } from '@/ui/components/deploy/catalog';
import DeployFollow from '@/ui/components/deploy/DeployFollow';
import type { FollowedJob } from '@/ui/components/deploy/DeployFollow';
import DockerInstall from '@/ui/components/deploy/DockerInstall';
import EnvRows from '@/ui/components/deploy/EnvRows';
import { envPayload, envRow } from '@/ui/components/deploy/envFile';
import type { EnvRow } from '@/ui/components/deploy/envFile';
import PickerButton from '@/ui/components/deploy/PickerButton';
import RepoList from '@/ui/components/deploy/RepoList';
import type { GitHubRepositories, GitLabRepositories } from '@/ui/components/deploy/RepoList';
import ScanSummary from '@/ui/components/deploy/ScanSummary';
import type { ScanDetection } from '@/ui/components/deploy/ScanSummary';
import { error, field, hint, iconButton, label, linkButton, sectionTitle, select } from '@/ui/components/deploy/styles';
import TemplateCatalogue from '@/ui/components/deploy/TemplateCatalogue';
import type { CatalogueGroup } from '@/ui/components/deploy/TemplateCatalogue';
import TemplateLogo from '@/ui/components/deploy/TemplateLogo';
import { PackError, archiveName, fromDrop, fromInput, isZip, pack } from '@/ui/components/deploy/zip';
import type { PickedFile } from '@/ui/components/deploy/zip';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuGroup, SelectMenuOption } from '@/ui/components/ui/select';
import { useZipUpload } from '@/ui/composables/useZipUpload';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { SolarCircleAlert as CircleAlert, SolarCopy as Copy, SolarLockKeyhole as LockKeyhole } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import githubRoutes from '@/ui/routes/workspace/github';
import gitlabRoutes from '@/ui/routes/workspace/gitlab';
import machinesRoutes from '@/ui/routes/workspace/machines';
import deployRoutes from '@/ui/routes/workspace/machines/deploy';
import servicesRoutes from '@/ui/routes/workspace/services';
import settingsRoutes from '@/ui/routes/workspace/settings';
import TrimmedInput from '@/ui/components/deploy/TrimmedInput';

export type TemplateField = {
    key: string;
    label: string;
    hint: string | null;
    secret: boolean;
    required: boolean;
    accept: boolean;
    generated: boolean;
    default: string;
};

export type ServiceTemplate = {
    slug: string;
    name: string;
    category: string;
    description: string;
    icon: string;
    kind: 'compose' | 'app' | 'image';
    /** Optional official Cloudflare setup, alongside the local installation. */
    cloudflareUrl?: string | null;
    cloudflareNotes?: string | null;
    setupWarnings?: string[];
    /** How it builds: null for ready-made stacks. */
    build?: 'railpack' | 'dockerfile' | 'template' | 'compose' | 'image' | null;
    /** The page's machine is too old for it. */
    needsUpdate?: boolean;
    port: number;
    web: boolean;
    portEditable: boolean;
    health: string | null;
    compose?: string | null;
    notes: string | null;
    env: TemplateField[];
};

export type DeployResult = {
    jobId: string;
    template: string;
    generated: { key: string; label: string; value: string }[];
    kept?: string[];
    url: string | null;
    localUrl: string | null;
    tunnel: string | null;
    port: number | null;
    notes: string | null;
    domain?: string | null;
    commit?: string | null;
    appUrl?: string | null;
    machineId?: number;
};

type DeployMachine = {
    id: number;
    name: string;
    provider: string | null;
    online: boolean;
    canDeployBuild?: boolean;
};

type Detection = ScanDetection & { healthPath?: string | null };

type Props = {
    templates: ServiceTemplate[];
    machineId: number;
    /** A template's slug to open on, like coding-agent from ?deploy=coding-agent. */
    startWith?: string | null;
    /** Opened from somewhere else (like the Agents machine picker): back closes it, so you land where you came from. */
    backCloses?: boolean;
    /** A folder or files dropped on the dashboard: packed, uploaded and looked at as it opens. */
    files?: PickedFile[] | null;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onDeployed?: (result: DeployResult) => void;
};

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

function request(url: string, body?: unknown): Promise<Response> {
    return fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        headers: {
            Accept: 'application/json',
            ...(body === undefined
                ? {}
                : {
                      'Content-Type': 'application/json',
                      'X-CSRF-TOKEN': csrf(),
                  }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

type Step = 'pick' | 'destination' | 'configure' | 'follow' | 'done';

type Capabilities = {
    canDeployBuild: boolean;
    canInspect: boolean;
    docker: { installed: boolean | null; canInstall: boolean };
    domains: { domain: string; app: string }[];
};

// A private repository over SSH: the machine makes a deploy key for the app,
// the person adds it to the repository, and the machine reads it with it.
type SshSource = {
    repo: string;
    service: string;
    publicKey: string | null;
    branch: string;
    commit: string | null;
    ref: string | null;
    busy: 'key' | 'resolve' | 'inspect' | null;
    error: string | null;
};

type ScanInput = {
    repository: string;
    ref?: string | null;
    baseDir?: string | null;
    service?: string | null;
};

type MachineAnswer = {
    jobId?: string;
    state?: string;
    publicKey?: string;
    commit?: string;
    ref?: string | null;
    detection?: Detection;
    error?: string;
    nextStep?: string;
};

type DeployForm = {
    service: string;
    port: string | number;
    repo: string;
    commit: string;
    branch: string | null;
    base_dir: string;
    compose_file: string;
    php: string;
    domain: string;
    wildcard: boolean;
    proxy: string;
    https: boolean;
    env: Record<string, string | boolean>;
};

function blankForm(): DeployForm {
    return {
        service: '',
        port: '',
        repo: '',
        commit: '',
        branch: null,
        base_dir: '',
        compose_file: '',
        php: '',
        domain: '',
        wildcard: false,
        proxy: '',
        https: true,
        env: {},
    };
}

/**
 * Everything the Vue component kept in refs. It lives in one object: the
 * handlers read and write `live.current` (so an await never sees a stale
 * value, like Vue's refs), and every write hands React a new snapshot to render.
 */
type State = {
    step: Step;
    // The machine it deploys to, and what its daemon can do.
    target: number;
    machines: DeployMachine[];
    capabilities: Capabilities | null;
    taken: { services: string[]; ports: number[] };
    machineProxy: string | null;
    canChooseProxy: boolean;
    canUseExternalProxy: boolean;
    canChooseHttps: boolean;
    // Like 203-0-113-5.sslip.io: names under it resolve to the machine's public address.
    freeAddress: string | null;
    // The catalogue.
    query: string;
    category: string;
    picked: string | null;
    // Your own code: a repository, a folder or .zip, or a prebuilt image.
    repoInput: string;
    detection: Detection | null;
    detectError: string | null;
    scanning: { label: string; viaMachine: boolean } | null;
    // The configure step shows what the scan found, rather than a repository field.
    fromScan: boolean;
    // A setup chosen before the scan (from the library), kept over what it finds.
    preferredSetup: string | null;
    github: GitHubRepositories | null;
    gitlab: GitLabRepositories | null;
    branches: { repo: string; names: string[] } | null;
    ssh: SshSource | null;
    sshSetup: string;
    // The deploy key belongs to the app's name, so it can't change after.
    lockedService: boolean;
    packing: boolean;
    packProgress: number;
    uploadName: string;
    dragging: number;
    // The setup being configured.
    selected: ServiceTemplate | null;
    form: DeployForm;
    healthDefaults: HealthForm;
    build: BuildForm;
    envRows: EnvRow[];
    importExample: boolean;
    addressMode: AddressMode;
    advancedOpen: boolean;
    // A template's settings that have defaults, shown when someone asks.
    fieldsOpen: boolean;
    // What the deploy said when it was turned down for Docker missing.
    dockerMessage: string | null;
    errors: Record<string, string>;
    submitting: boolean;
    suggested: { service: string; port: string | number } | null;
    nameBase: string;
    result: DeployResult | null;
    followJob: string | null;
    followed: FollowedJob | null;
    copied: string | null;
};

function initialState(machineId: number): State {
    const healthDefaults = defaultHealth({ kind: 'app', web: true, health: '/' }, null, true);

    return {
        step: 'pick',
        target: machineId,
        machines: [],
        capabilities: null,
        taken: { services: [], ports: [] },
        machineProxy: null,
        canChooseProxy: false,
        canUseExternalProxy: false,
        canChooseHttps: false,
        freeAddress: null,
        query: '',
        category: OWN_CODE,
        picked: null,
        repoInput: '',
        detection: null,
        detectError: null,
        scanning: null,
        fromScan: false,
        preferredSetup: null,
        github: null,
        gitlab: null,
        branches: null,
        ssh: null,
        sshSetup: '',
        lockedService: false,
        packing: false,
        packProgress: 0,
        uploadName: '',
        dragging: 0,
        selected: null,
        form: blankForm(),
        healthDefaults,
        build: emptyBuild(healthDefaults),
        envRows: [],
        importExample: false,
        addressMode: 'free',
        advancedOpen: false,
        fieldsOpen: false,
        dockerMessage: null,
        errors: {},
        submitting: false,
        suggested: null,
        nameBase: '',
        result: null,
        followJob: null,
        followed: null,
        copied: null,
    };
}

// What the Vue computeds worked out, from a state: the render passes its
// snapshot, the handlers the live one.

// Until the machine has answered, it's taken to be up to date.
const canDeployBuildOf = (st: State): boolean => st.capabilities?.canDeployBuild ?? true;

const isOwnCodeOf = (st: State): boolean => st.category === OWN_CODE;

const methodFor = (st: State): BuildMethod => (st.selected ? methodOf(st.selected) : 'dockerfile');

const isAppLikeOf = (st: State): boolean => st.selected?.kind === 'app' || st.selected?.kind === 'image';

const uploadSourceOf = (st: State) => (st.detection?.upload && st.form.repo === st.detection.repo ? st.detection.upload : null);

// Each setting can be kept to the build or the running app where the build reads them.
const showFlagsOf = (st: State): boolean => canDeployBuildOf(st) && ['railpack', 'dockerfile', 'template'].includes(methodFor(st));

const offersFreeOf = (st: State): boolean => Boolean(st.selected?.web) && isAppLikeOf(st) && canDeployBuildOf(st) && st.freeAddress !== null;

const buildOptionsOf = (st: State) => ({
    canDeployBuild: canDeployBuildOf(st),
    upload: uploadSourceOf(st) !== null,
    web: Boolean(st.selected?.web),
});

// The settings a .env.example suggests, minus the ones the setup fills in itself.
const OWN_SETTINGS = ['PORT', 'HOST', 'DOCKER_BRIDGE'];

function exampleVariablesOf(st: State): { name: string; value: string }[] {
    const own = new Set([...OWN_SETTINGS, ...(st.selected?.env.map((entry) => entry.key) ?? [])]);

    return (st.detection?.envExample?.variables ?? []).filter((variable) => !own.has(variable.name));
}

function countsOf(templates: ServiceTemplate[]): Record<string, number> {
    const totals: Record<string, number> = { All: templates.length };
    for (const template of templates) {
        totals[template.category] = (totals[template.category] ?? 0) + 1;
    }

    return totals;
}

function groupsOf(templates: ServiceTemplate[], query: string, category: string): CatalogueGroup[] {
    const counts = countsOf(templates);
    const ranked = [...templates].sort((a, b) => featuredRank(a.slug) - featuredRank(b.slug));
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const browsing = category === 'All' && words.length === 0;
    const matches = ranked.filter((template) => {
        if (category !== 'All' && template.category !== category) {
            return false;
        }
        const haystack = `${template.name} ${template.slug} ${template.description} ${template.category}`.toLowerCase();

        return words.every((word) => haystack.includes(word));
    });
    const order = category === 'All' ? [...SECTION_ORDER, ...Object.keys(counts).filter((name) => name !== 'All' && !SECTION_ORDER.includes(name))] : [category];

    return order
        .map((name) => {
            const items = matches.filter((template) => template.category === name);

            return {
                category: name,
                count: browsing ? (counts[name] ?? 0) : items.length,
                items: browsing ? items.slice(0, 6) : items,
                more: browsing && items.length > 6,
            };
        })
        .filter((group) => group.items.length > 0);
}

function railLabel(value: string): string {
    if (value === 'All') return trans('All services');
    if (value === OWN_CODE) return trans('Your own code');

    return trans(value);
}

function columns(): number {
    if (window.matchMedia('(min-width: 640px)').matches) return 3;

    return window.matchMedia('(min-width: 560px)').matches ? 2 : 1;
}

// What code can be built with: Railpack, its own Dockerfile or Compose file,
// a prebuilt image instead, or ServerOS's setup for a framework.
const GENERIC = ['auto-build', 'custom-dockerfile', 'compose-file', 'docker-image'];

function repoServiceName(repo: string): string {
    const name = repo
        .replace(/\.git$/, '')
        .replace(/\/tree\/.*$/, '')
        .split(/[/:]/)
        .pop()
        ?.toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^[^a-z]+|-+$/g, '');

    return (name ?? '').slice(0, 63);
}

function serviceNameFor(template: ServiceTemplate): string {
    const name = template.slug === 'custom-dockerfile' || template.slug === 'auto-build' || template.slug === 'docker-image' || template.compose ? 'app' : template.slug;

    return name.replace(/[^a-z0-9-]/g, '-').slice(0, 63);
}

function templateEnv(template: ServiceTemplate): Record<string, string | boolean> {
    return Object.fromEntries(template.env.map((entry) => [entry.key, entry.accept ? false : entry.default]));
}

function uploadLabel(files: PickedFile[]): string {
    if (files.length === 1) return files[0].file.name;
    const name = archiveName(files);

    return name === 'app.zip' ? trans(':count files', { count: String(files.length) }) : name.replace(/\.zip$/, '');
}

// An app's template settings that have a default are filled in quietly;
// only the ones that need an answer show until someone opens them.
function needsInput(entry: TemplateField): boolean {
    return entry.accept || (entry.required && entry.default === '');
}

const ADVANCED_KEYS = /^(port|health_path|dockerfile|template|build\.)/;

/** v-model.number: a number when it reads as one, else what was typed. */
function asNumber(value: string): string | number {
    const parsed = parseFloat(value);

    return Number.isNaN(parsed) ? value : parsed;
}

export default function DeployServiceDialog({ templates, machineId, startWith = null, backCloses = false, files = null, open = false, onOpenChange, onDeployed }: Props) {
    const page = usePage<{ githubApp: boolean; workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;

    const [s, setSnapshot] = useState<State>(() => initialState(machineId));
    const live = useRef<State>(s);
    const L = (): State => live.current;
    function update(patch: Partial<State>): void {
        live.current = { ...live.current, ...patch };
        setSnapshot(live.current);
    }
    function setForm(patch: Partial<DeployForm>): void {
        update({ form: { ...live.current.form, ...patch } });
    }
    // The SSH source is changed in place, like the Vue code did: a step that
    // waits on the machine checks it's still the same one when it answers.
    function commitSsh(): void {
        update({});
    }

    // Vue's nextTick: runs after the next render reaches the DOM.
    const ticks = useRef<(() => void)[]>([]);
    useEffect(() => {
        if (ticks.current.length === 0) return;
        ticks.current.splice(0).forEach((fn) => fn());
    });
    function nextTick(fn: () => void): void {
        ticks.current.push(fn);
        update({});
    }

    // The open prop, for steps that wait on the machine.
    const openRef = useRef(open);
    useEffect(() => {
        openRef.current = open;
    }, [open]);

    const searchInput = useRef<HTMLInputElement | null>(null);
    const repoField = useRef<HTMLInputElement | null>(null);
    const fileInput = useRef<HTMLInputElement | null>(null);
    const folderPicker = useRef<HTMLInputElement | null>(null);
    const scanToken = useRef(0);

    const zip = useZipUpload();
    const zipUploading = useRef(false);
    useEffect(() => {
        zipUploading.current = zip.uploading;
    }, [zip.uploading]);
    const busyNow = (): boolean => live.current.packing || zipUploading.current || live.current.scanning !== null;

    useWatch(machineId, (id) => update({ target: id }));

    // The catalogue.
    const counts = useMemo(() => countsOf(templates), [templates]);
    const groups = useMemo(() => groupsOf(templates, s.query, s.category), [templates, s.query, s.category]);
    const visible = useMemo(() => groups.flatMap((group) => group.items), [groups]);
    const visibleNow = (): ServiceTemplate[] => groupsOf(templates, live.current.query, live.current.category).flatMap((group) => group.items);

    function templateBySlug(slugName: string | null | undefined): ServiceTemplate | null {
        return templates.find((template) => template.slug === slugName) ?? null;
    }

    useWatch(s.query, (text) => {
        update({ picked: visibleNow()[0]?.slug ?? null });
        if (text.trim() && isOwnCodeOf(L()) && !looksLikeRepository(text)) {
            update({ category: 'All' });
        }
    });
    useEffect(() => {
        if (!visible.some((template) => template.slug === live.current.picked)) {
            update({ picked: visible[0]?.slug ?? null });
        }
    }, [visible]);

    function seeAll(name: string): void {
        update({ category: name });
    }

    function movePick(by: number): void {
        const list = visibleNow();
        if (!list.length) return;
        const at = list.findIndex((template) => template.slug === L().picked);
        const next = Math.min(list.length - 1, Math.max(0, (at < 0 ? 0 : at) + by));
        update({ picked: list[next].slug });
        nextTick(() => document.getElementById(`template-${live.current.picked}`)?.scrollIntoView({ block: 'nearest' }));
    }

    function onSearchKeydown(event: ReactKeyboardEvent<HTMLInputElement>): void {
        const text = L().query.trim();

        if (event.key === 'Enter' && looksLikeRepository(text)) {
            event.preventDefault();
            update({ query: '' });
            importRepository(text);

            return;
        }

        if (isOwnCodeOf(L())) return;

        const by = columns();
        const moves: Record<string, number> = {
            ArrowDown: by,
            ArrowUp: -by,
            ArrowRight: 1,
            ArrowLeft: -1,
        };
        const move = moves[event.key];
        const caretKey = (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && L().query !== '';
        const pickedNow = templateBySlug(L().picked);

        if (move !== undefined && !caretKey) {
            event.preventDefault();
            movePick(move);
        } else if (event.key === 'Enter' && pickedNow) {
            event.preventDefault();
            choose(pickedNow);
        }
    }

    function onSearchPaste(event: ReactClipboardEvent<HTMLInputElement>): void {
        const text = event.clipboardData?.getData('text')?.trim() ?? '';
        if (looksLikeRepository(text) && L().query.trim() === '') {
            event.preventDefault();
            importRepository(text);
        }
    }

    async function loadRepositories(): Promise<void> {
        await Promise.all([loadGitHub(), loadGitLab()]);
    }

    async function loadGitLab(): Promise<void> {
        if (L().gitlab) {
            return;
        }

        try {
            const response = await request(onWorkspace(gitlabRoutes.repositories(slug)).url);

            update({
                gitlab: response.ok ? await response.json() : { connected: false, accounts: [], repositories: [] },
            });
        } catch {
            update({ gitlab: { connected: false, accounts: [], repositories: [] } });
        }
    }

    async function loadGitHub(): Promise<void> {
        if (L().github || !page.props.githubApp) {
            return;
        }

        try {
            const response = await request(onWorkspace(githubRoutes.repositories(slug)).url);

            update({
                github: response.ok ? await response.json() : { connected: false, accounts: [], repositories: [] },
            });
        } catch {
            update({ github: { connected: false, accounts: [], repositories: [] } });
        }
    }

    async function loadBranches(found: Detection): Promise<void> {
        const match = found.upload ? null : found.repo.match(/^https:\/\/github\.com\/([^/]+)\/(.+?)(?:\.git)?$/);
        const fromGitLab = !found.upload && !match && found.repo.startsWith('https://');

        if (!match && !fromGitLab) {
            return;
        }

        try {
            const response = await request(
                onWorkspace(
                    match
                        ? githubRoutes.branches({
                              workspace: slug,
                              owner: match[1],
                              repo: match[2],
                          })
                        : gitlabRoutes.branches(slug, {
                              query: { repo: found.repo },
                          }),
                ).url,
            );
            const names = response.ok ? (await response.json()).branches : null;

            // An answer for a repository that's no longer shown is dropped.
            if (names && L().detection?.repo === found.repo) {
                update({ branches: { repo: found.repo, names } });
            }
        } catch {}
    }

    function resetOwnCode(): void {
        scanToken.current++;
        update({
            scanning: null,
            detection: null,
            detectError: null,
            ssh: null,
            sshSetup: '',
            fromScan: false,
            preferredSetup: null,
        });
    }

    function importRepository(text: string): void {
        const repository = text.trim();
        if (!repository || busyNow()) return;

        update({ category: OWN_CODE, repoInput: repository });

        if (isSshRepository(repository)) {
            startSsh(repository);

            return;
        }

        void scan({ repository });
    }

    function submitRepo(): void {
        const text = L().repoInput.trim();
        if (!text) {
            repoField.current?.focus();

            return;
        }
        if (!looksLikeRepository(text) && !/^[\w.-]+\/[\w.-]+$/.test(text)) {
            update({
                detectError: trans('Paste the repository’s address, like https://github.com/you/app or git@gitlab.com:you/app.git.'),
            });

            return;
        }
        importRepository(text);
    }

    /**
     * Works out what a repository is: GitHub's API for a github.com one, the
     * machine for any other host (it fetches the repository, with the app's
     * deploy key for an SSH address). Opens the setup with what it found.
     */
    async function scan(input: ScanInput, keep = false): Promise<void> {
        const token = ++scanToken.current;
        const overSsh = isSshRepository(input.repository);
        update({
            scanning: {
                label: repositoryLabel(input.repository).split('/tree/')[0],
                viaMachine: overSsh,
            },
            detectError: null,
        });

        try {
            let found: Detection | null = null;
            let inspect = overSsh;

            if (!overSsh) {
                const repository =
                    input.ref || input.baseDir
                        ? `${input.repository.replace(/\.git$/, '').split('/tree/')[0]}/tree/${input.ref ?? L().detection?.branch ?? 'HEAD'}${input.baseDir ? `/${input.baseDir}` : ''}`
                        : input.repository;
                const response = await request(onWorkspace(servicesRoutes.detect(slug)).url, { repository, machine: L().target });
                const body = await response.json().catch(() => ({}));
                if (token !== scanToken.current) return;

                if (response.ok) {
                    found = body as Detection;
                } else if (response.status === 422 && body.inspect === true) {
                    inspect = true;
                } else {
                    update({ detectError: describe(response.status, body) });

                    return;
                }
            }

            if (inspect) {
                update({ scanning: { label: L().scanning?.label ?? '', viaMachine: true } });
                found = await inspectRepository(input, token);
            }
            if (token !== scanToken.current || !found) return;

            continueFromScan(found, { keep, service: input.service ?? null });
        } catch (cause) {
            if (token === scanToken.current) update({ detectError: errorMessage(cause) });
        } finally {
            if (token === scanToken.current) update({ scanning: null });
        }
    }

    /** Runs a short job on the machine and waits for its answer, asking every 2 s. */
    async function machineJob(url: string, body: Record<string, unknown>, token: () => boolean, seconds: number): Promise<{ answer: MachineAnswer | null; error: string | null }> {
        const machine = L().target;
        const response = await request(url, body).catch(() => null);
        if (!response) {
            return {
                answer: null,
                error: trans('Couldn’t reach ServerOS. Try again.'),
            };
        }
        let answer = (await response.json().catch(() => ({}))) as MachineAnswer;
        if (!response.ok) {
            return { answer: null, error: describe(response.status, answer) };
        }

        const deadline = Date.now() + seconds * 1000;
        while ((answer.state === 'queued' || answer.state === 'running') && answer.jobId && Date.now() < deadline) {
            await sleep(2000);
            if (!token()) return { answer: null, error: null };
            const next = await request(
                onWorkspace(
                    deployRoutes.job({
                        workspace: slug,
                        machine,
                        job: answer.jobId,
                    }),
                ).url,
            ).catch(() => null);
            if (next?.ok) answer = (await next.json()) as MachineAnswer;
        }
        if (answer.state === 'queued' || answer.state === 'running') {
            return {
                answer: null,
                error: trans('The machine hasn’t answered yet. Check it’s online, then try again.'),
            };
        }
        if (answer.error) {
            return {
                answer: null,
                error: [answer.error, answer.nextStep]
                    .filter(Boolean)
                    .map((part) => part!.replace(/\.?$/, '.'))
                    .join(' '),
            };
        }

        return { answer, error: null };
    }

    async function inspectRepository(input: ScanInput, token: number): Promise<Detection | null> {
        const { answer, error: problem } = await machineJob(
            onWorkspace(
                deployRoutes.inspect({
                    workspace: slug,
                    machine: L().target,
                }),
            ).url,
            {
                repository: input.repository,
                ref: input.ref ?? null,
                base_dir: input.baseDir ?? null,
                service: input.service ?? null,
            },
            () => token === scanToken.current && openRef.current,
            200,
        );
        if (token !== scanToken.current) return null;
        if (problem) update({ detectError: problem });

        return answer?.detection ?? null;
    }

    function cancelScan(): void {
        scanToken.current++;
        update({ scanning: null });
    }

    /** Another branch or folder of the same code: looks again, keeping what's been filled in. */
    function rescan(change: { branch?: string; folder?: string }): void {
        const found = L().detection;
        if (!found || found.upload || busyNow()) return;
        void scan(
            {
                repository: found.repo,
                ref: change.branch ?? found.branch,
                baseDir: change.folder !== undefined ? change.folder || null : (found.baseDir ?? null),
                service: L().lockedService ? L().form.service : null,
            },
            true,
        );
    }

    function startSsh(repo: string): void {
        resetOwnCode();
        update({
            ssh: {
                repo,
                service: freeName(repoServiceName(repo) || 'app'),
                publicKey: null,
                branch: '',
                commit: null,
                ref: null,
                busy: null,
                error: null,
            },
        });
    }

    async function makeKey(): Promise<void> {
        const current = L().ssh;
        if (!current || current.busy) return;
        current.busy = 'key';
        current.error = null;
        commitSsh();
        const { answer, error: problem } = await machineJob(
            onWorkspace(
                deployRoutes.key({
                    workspace: slug,
                    machine: L().target,
                }),
            ).url,
            { service: current.service },
            () => live.current.ssh === current && openRef.current,
            60,
        );
        current.busy = null;
        current.error = problem;
        if (answer?.publicKey) current.publicKey = answer.publicKey;
        commitSsh();
    }

    // Newer daemons read the repository with the key and work out what it is.
    async function inspectSsh(): Promise<void> {
        const current = L().ssh;
        if (!current || current.busy) return;
        current.busy = 'inspect';
        current.error = null;
        commitSsh();
        await scan({
            repository: current.repo,
            ref: current.branch || null,
            service: current.service,
        });
        if (live.current.ssh === current) {
            current.busy = null;
            commitSsh();
        }
    }

    // Older daemons only look up the branch's commit; the setup is chosen by hand.
    async function lookUpBranch(): Promise<void> {
        const current = L().ssh;
        if (!current || current.busy) return;
        current.busy = 'resolve';
        current.error = null;
        commitSsh();
        const body: Record<string, string> = {
            service: current.service,
            repo: current.repo,
        };
        if (current.branch) body.ref = current.branch;
        const { answer, error: problem } = await machineJob(
            onWorkspace(
                deployRoutes.resolve({
                    workspace: slug,
                    machine: L().target,
                }),
            ).url,
            body,
            () => live.current.ssh === current && openRef.current,
            60,
        );
        current.busy = null;
        current.error = problem;
        if (answer?.commit) {
            current.commit = answer.commit;
            current.ref = answer.ref ?? null;
        }
        commitSsh();
    }

    function continueSsh(): void {
        const current = L().ssh;
        const template = templateBySlug(L().sshSetup);
        if (!current?.commit || !template) return;
        choose(template, { repo: current.repo, commit: current.commit });
        setForm({ service: current.service });
        update({
            suggested: { service: current.service, port: L().form.port },
            lockedService: true,
        });
    }

    async function takeFiles(files: PickedFile[]): Promise<void> {
        if (busyNow()) return;
        update({ category: OWN_CODE });
        resetOwnCode();

        if (files.length === 0) {
            update({
                detectError: trans('Nothing to upload once dependencies and build folders are left out.'),
            });

            return;
        }

        update({ uploadName: uploadLabel(files) });
        let file = files[0].file;

        if (!(files.length === 1 && isZip(file))) {
            update({ packing: true, packProgress: 0 });
            try {
                file = await pack(files, (done) => update({ packProgress: done }));
            } catch (cause) {
                update({
                    detectError: cause instanceof PackError ? cause.message : errorMessage(cause),
                });

                return;
            } finally {
                update({ packing: false });
            }
        }

        const found = await zip.upload(L().target, file);
        if (fileInput.current) fileInput.current.value = '';
        if (folderPicker.current) folderPicker.current.value = '';
        if (!found) {
            update({ detectError: zip.errorNow() });

            return;
        }
        continueFromScan(found as unknown as Detection);
    }

    async function onDrop(transfer: DataTransfer | null): Promise<void> {
        update({ dragging: 0 });
        void takeFiles(await fromDrop(transfer));
    }

    function onPick(event: ChangeEvent<HTMLInputElement>): void {
        void takeFiles(fromInput(event.target.files));
    }

    useWatch(s.category, (next) => {
        if (next === OWN_CODE) {
            void loadRepositories();
        }
    });

    useWatch(s.errors.form, (message) => {
        if (message) {
            toast.error(message);
        }
    });

    function freeName(base: string): string {
        const taken = L().taken;
        if (!taken.services.includes(base)) {
            return base;
        }

        const stem = base.slice(0, 59);
        let n = 2;

        while (taken.services.includes(`${stem}-${n}`)) {
            n++;
        }

        return `${stem}-${n}`;
    }

    function freePort(port: number): number {
        const taken = L().taken;
        let free = port;

        while (taken.ports.includes(free) && free < 65535) {
            free++;
        }

        return free;
    }

    async function loadTaken(): Promise<void> {
        const machine = L().target;

        try {
            const response = await request(
                onWorkspace(
                    deployRoutes.taken({
                        workspace: slug,
                        machine,
                    }),
                ).url,
            );

            if (!response.ok || machine !== L().target) {
                return;
            }

            const body = (await response.json()) as {
                services: string[];
                ports: number[];
                proxy?: string | null;
                canChooseProxy?: boolean;
                canChooseHttps?: boolean;
                canUseExternalProxy?: boolean;
                canDeployBuild?: boolean;
                canInspect?: boolean;
                docker?: { installed: boolean | null; canInstall: boolean };
                domains?: { domain: string; app: string }[];
                freeAddress?: string | null;
                machines?: DeployMachine[];
            };
            update({
                taken: { services: body.services, ports: body.ports },
                freeAddress: body.freeAddress ?? null,
                machineProxy: body.proxy ?? null,
                canChooseProxy: Boolean(body.canChooseProxy),
                canChooseHttps: Boolean(body.canChooseHttps),
                canUseExternalProxy: Boolean(body.canUseExternalProxy),
                capabilities: {
                    canDeployBuild: body.canDeployBuild ?? false,
                    canInspect: body.canInspect ?? false,
                    docker: body.docker ?? { installed: null, canInstall: false },
                    domains: body.domains ?? [],
                },
                ...(body.machines?.length ? { machines: body.machines } : {}),
            });
        } catch {
            return;
        }

        const st = L();
        const template = st.selected;

        if (st.step === 'configure' && template && st.suggested && st.form.service === st.suggested.service && st.form.port === st.suggested.port && !st.lockedService) {
            const service = freeName(st.nameBase || st.suggested.service);
            const port = template.portEditable && template.kind === 'compose' ? freePort(template.port) : st.form.port;
            setForm({ service, port });
            update({ suggested: { service, port } });
        }
    }

    useWatch(s.target, () => {
        if (openRef.current) void loadTaken();
    });

    /** The port a setup starts with: what the scan found, or its own. */
    function defaultPort(template: ServiceTemplate, found: Detection | null): number | '' {
        if (template.kind === 'compose') {
            return template.portEditable ? freePort(template.port) : template.port;
        }
        if (!template.portEditable) return template.port;
        const how = methodOf(template);
        const canBuild = canDeployBuildOf(L());
        // A newer daemon reads the port itself (EXPOSE, or what Compose publishes).
        if (how === 'compose') {
            return found?.composePort ?? (canBuild ? '' : template.port);
        }
        if (how === 'image') return canBuild ? '' : template.port;
        if (how === 'dockerfile') {
            return found?.port ?? (canBuild ? '' : template.port);
        }

        return template.port;
    }

    function offersFreeFor(template: ServiceTemplate): boolean {
        return template.web && (template.kind === 'app' || template.kind === 'image') && canDeployBuildOf(L()) && L().freeAddress !== null;
    }

    /**
     * Switches the setup, keeping what isn't about how it's built: the name,
     * the address and the settings.
     */
    function applyTemplate(template: ServiceTemplate): void {
        const st = L();
        const found = st.fromScan ? st.detection : null;
        const same = st.selected?.slug === template.slug;
        const port = defaultPort(template, found);
        const form: DeployForm = {
            ...st.form,
            port,
            compose_file: template.compose ? (found?.composeFile ?? template.compose) : '',
            // A Compose file is named by its path from the root instead.
            base_dir: template.compose ? '' : (found?.baseDir ?? ''),
            php: found?.php && found.template === template.slug ? found.php : '',
            // Looking at another branch or folder keeps what was typed in.
            env: same ? st.form.env : templateEnv(template),
        };
        const path = found?.healthPath && found.template === template.slug ? found.healthPath : null;
        const healthDefaults = defaultHealth(template, path, canDeployBuildOf(st));
        const patch: Partial<State> = {
            selected: template,
            form,
            healthDefaults,
            build: {
                ...st.build,
                health: { ...healthDefaults },
                image: template.kind === 'image' ? st.build.image : '',
            },
            errors: {},
        };
        if (offersFreeFor(template)) {
            patch.addressMode = methodOf(template) === 'compose' && port === '' ? 'none' : 'free';
        }
        update(patch);
    }

    /** A fresh setup of a template: from the library, or for code just scanned. */
    function choose(
        template: ServiceTemplate | null | undefined,
        from: {
            repo: string;
            commit: string;
            branch?: string | null;
            baseDir?: string | null;
            name?: string;
        } | null = null,
        local = false,
    ): void {
        if (!template) {
            return;
        }

        if (template.cloudflareUrl && !local) {
            update({ selected: template, step: 'destination' });

            return;
        }

        if (!from) {
            update({ fromScan: false, detection: null });
        }
        const nameBase = from ? from.name || repoServiceName(from.repo) || serviceNameFor(template) : serviceNameFor(template);
        update({ lockedService: false, nameBase });
        update({
            form: {
                service: freeName(nameBase),
                port: '',
                repo: from?.repo ?? '',
                commit: from?.commit ?? '',
                branch: from?.branch ?? null,
                base_dir: from?.baseDir ?? '',
                compose_file: '',
                php: '',
                domain: '',
                wildcard: false,
                proxy: '',
                https: true,
                env: {},
            },
            build: emptyBuild(L().healthDefaults),
            envRows: [],
            importExample: false,
            addressMode: 'free',
            advancedOpen: false,
            fieldsOpen: false,
            dockerMessage: null,
            selected: null,
        });
        applyTemplate(template);
        update({
            suggested: { service: L().form.service, port: L().form.port },
            step: 'configure',
        });
    }

    /** Opens the setup for what a scan or an upload found. */
    function continueFromScan(found: Detection, options: { keep?: boolean; service?: string | null } = {}): void {
        const keep = options.keep && L().step === 'configure';
        update({ detection: found, fromScan: true });
        const setup =
            L().preferredSetup ??
            found.template ??
            // An upload isn't matched against Railpack: build what it can't name with it.
            (canDeployBuildOf(L()) ? 'auto-build' : 'custom-dockerfile');
        const template = templateBySlug(setup) ?? templateBySlug('custom-dockerfile');
        if (!template) return;

        if (keep) {
            setForm({
                repo: found.repo,
                commit: found.commit ?? '',
                branch: found.branch,
            });
            applyTemplate(template);
        } else {
            // An app in a folder of a monorepo is named after the folder.
            const name = found.upload ? repoServiceName(found.upload.filename.replace(/\.zip$/i, '')) : repoServiceName(found.baseDir || found.repo);
            choose(template, {
                repo: found.repo,
                commit: found.commit ?? '',
                branch: found.upload ? null : found.branch,
                baseDir: found.baseDir ?? null,
                name: name || 'app',
            });
            if (options.service) {
                setForm({ service: options.service });
                update({
                    suggested: {
                        service: options.service,
                        port: L().form.port,
                    },
                    lockedService: true,
                });
            }
        }
        void loadBranches(found);
    }

    function changeSetup(setup: string): void {
        const template = templateBySlug(setup);
        if (template && template.slug !== L().selected?.slug) {
            applyTemplate(template);
        }
    }

    function openAdvanced(): void {
        update({ advancedOpen: true });
        nextTick(() => document.getElementById('deploy-advanced')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    }

    useWatch(s.importExample, (on) => {
        const examples = exampleVariablesOf(L());
        const rows = L().envRows;
        if (on) {
            const have = new Set(rows.map((row) => row.name));
            update({
                envRows: [...examples.filter((variable) => !have.has(variable.name)).map((variable) => envRow(variable.name, variable.value)), ...rows],
            });
        } else {
            // Takes back the ones still as the example had them.
            update({
                envRows: rows.filter((row) => !examples.some((variable) => variable.name === row.name && variable.value === row.value)),
            });
        }
    });

    // An image's name makes a good app name, until someone types their own.
    useWatch(s.build.image, (image) => {
        const st = L();
        if (st.selected?.kind !== 'image' || st.lockedService || !st.suggested || st.form.service !== st.suggested.service) {
            return;
        }
        const name = image
            .replace(/@.*$/, '')
            .replace(/:[^/]*$/, '')
            .split('/')
            .pop()
            ?.toLowerCase()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/^[^a-z]+|-+$/g, '')
            .slice(0, 63);
        const service = freeName(name || 'app');
        setForm({ service });
        update({ suggested: { ...st.suggested, service } });
    });

    function back(): void {
        if (L().step === 'configure' && L().selected?.cloudflareUrl) {
            update({ step: 'destination' });

            return;
        }
        if (backCloses) {
            onOpenChange?.(false);

            return;
        }
        const st = L();
        if (st.fromScan || st.selected?.kind === 'image') {
            update({ category: OWN_CODE });
        }
        update({ step: 'pick' });
        nextTick(() => (isOwnCodeOf(live.current) ? repoField.current : searchInput.current)?.focus());
    }

    function dockerInstalled(): void {
        update({
            errors: Object.fromEntries(Object.entries(L().errors).filter(([key]) => key !== 'docker')),
        });
        void loadTaken();
    }

    async function deploy(): Promise<void> {
        const st = L();
        const template = st.selected;

        if (!template || st.submitting) {
            return;
        }

        const code = template.kind === 'app';
        const image = template.kind === 'image';

        // An SSH repository deploys a commit its machine looked up with the app's deploy key.
        if (code && !uploadSourceOf(st) && isSshRepository(st.form.repo) && !/^[0-9a-f]{40}$/i.test(st.form.commit)) {
            const keep = template.slug;
            update({ preferredSetup: keep, category: OWN_CODE });
            const service = st.form.service;
            startSsh(st.form.repo);
            update({ preferredSetup: keep, sshSetup: keep });
            const ssh = L().ssh;
            if (ssh) {
                ssh.branch = st.form.commit;
                ssh.service = service || ssh.service;
            }
            update({ step: 'pick' });

            return;
        }

        update({ submitting: true, errors: {} });
        const machine = st.target;
        const form = st.form;
        const offersFree = offersFreeOf(st);
        const isAppLike = isAppLikeOf(st);

        const env = Object.fromEntries(Object.entries(form.env).map(([key, value]) => [key, typeof value === 'boolean' ? (value ? 'true' : '') : value]));
        const settings = envPayload(st.envRows);
        const wantsDomain = offersFree ? st.addressMode === 'domain' : true;
        const usingFree = offersFree && st.addressMode === 'free';
        const domain = template.web && wantsDomain && form.domain ? bareDomain(form.domain) : null;
        const routed = Boolean(domain || usingFree);
        const port = form.port === '' || form.port === null ? null : Number(form.port);

        try {
            const response = await request(
                onWorkspace(
                    machinesRoutes.deploy({
                        workspace: slug,
                        machine,
                    }),
                ).url,
                {
                    template: template.slug,
                    service: form.service,
                    port: template.portEditable ? port : null,
                    repo: code ? form.repo : null,
                    commit: code ? form.commit || null : null,
                    branch: code && form.branch ? form.branch : null,
                    health_path: code || image ? st.build.health.path || '/' : null,
                    compose_file: template.compose ? form.compose_file || null : null,
                    base_dir: code && !template.compose ? form.base_dir || null : null,
                    php: code && form.php ? form.php : null,
                    domain,
                    wildcard: Boolean(domain && form.wildcard && (form.proxy || st.machineProxy) !== 'none'),
                    proxy: routed && st.canChooseProxy && form.proxy && form.proxy !== (st.machineProxy ?? 'caddy') ? form.proxy : null,
                    https: domain && st.canChooseHttps && (form.proxy || st.machineProxy) !== 'none' ? form.https : null,
                    env,
                    extra_env: isAppLike ? settings.text || null : null,
                    ...(isAppLike && showFlagsOf(st) && Object.keys(settings.flags).length ? { env_flags: settings.flags } : {}),
                    ...(offersFree ? { free_address: st.addressMode !== 'none' } : {}),
                    ...(isAppLike
                        ? {
                              build: buildPayload(st.build, methodFor(st), st.healthDefaults, buildOptionsOf(st)),
                          }
                        : {}),
                },
            );
            const body = await response.json().catch(() => ({}));

            if (response.status === 422 && body.errors) {
                const errors = Object.fromEntries(Object.entries(body.errors as Record<string, string[]>).map(([key, messages]) => [key, messages[0]]));
                const patch: Partial<State> = { errors };
                if (errors.docker) patch.dockerMessage = errors.docker;
                if (Object.keys(errors).some((key) => key.startsWith('env.'))) {
                    patch.fieldsOpen = true;
                }
                if (Object.keys(errors).some((key) => ADVANCED_KEYS.test(key))) {
                    patch.advancedOpen = true;
                }
                update(patch);
                nextTick(() =>
                    document.querySelector('#deploy-configure [role="alert"], #deploy-configure .text-status-down')?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
                );

                return;
            }

            if (!response.ok) {
                update({ errors: { form: describe(response.status, body) } });

                return;
            }

            const result: DeployResult = { ...(body as DeployResult), machineId: machine };
            const followJob = result.appUrl ? result.jobId : null;
            update({
                result,
                followJob,
                followed: null,
                step: followJob ? 'follow' : 'done',
            });
            onDeployed?.(result);
        } catch (cause) {
            update({ errors: { form: errorMessage(cause) } });
        } finally {
            update({ submitting: false });
        }
    }

    async function copy(key: string, value: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(value);
            update({ copied: key });
            setTimeout(() => {
                if (live.current.copied === key) {
                    update({ copied: null });
                }
            }, 1600);
        } catch {}
    }

    // Another machine, or the first answer from this one: what its daemon can
    // do changes the defaults a new app gets, unless they've been changed.
    const canDeployBuild = canDeployBuildOf(s);
    useWatch(canDeployBuild, (now) => {
        const st = L();
        const template = st.selected;
        if (st.step !== 'configure' || !template) return;
        const before = st.healthDefaults;
        const healthDefaults = defaultHealth(template, before.path, now);
        const health = st.build.health;
        const patch: Partial<State> = { healthDefaults };
        if (health.enabled === before.enabled && health.any === before.any && health.startPeriod === before.startPeriod) {
            patch.build = { ...st.build, health: { ...healthDefaults, path: health.path } };
        }
        update(patch);
        if (st.form.port === '' && !now) setForm({ port: template.port });
    });

    function onDragEnter(): void {
        if (isOwnCodeOf(L()) && !busyNow() && !L().ssh) update({ dragging: L().dragging + 1 });
    }

    function focusFirst(): void {
        if (L().step !== 'pick') return;
        (isOwnCodeOf(L()) ? repoField.current : searchInput.current)?.focus();
    }

    // The startWith template this open already went to, so Back stays in the library.
    const startedWith = useRef<string | null>(null);

    useEffect(() => {
        if (open) {
            startedWith.current = null;
            update({
                step: 'pick',
                target: machineId,
                query: '',
                category: OWN_CODE,
                selected: null,
                repoInput: '',
            });
            resetOwnCode();
            update({
                lockedService: false,
                result: null,
                followJob: null,
                followed: null,
                errors: {},
                dockerMessage: null,
            });
            void loadTaken();
            void loadRepositories();
        } else {
            // Stops any scan still waiting on the machine.
            scanToken.current++;
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    // Opened with files dropped on the dashboard: start on them, as if dropped in here.
    useEffect(() => {
        if (open && files?.length && live.current.step === 'pick') {
            nextTick(() => void takeFiles(files));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, files]);

    // Opened from a link that names a template: go straight to setting it up.
    useEffect(() => {
        if (open && startWith && startedWith.current !== startWith && live.current.step === 'pick') {
            const template = templates.find((t) => t.slug === startWith);
            if (!template) return;
            startedWith.current = startWith;
            choose(template);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, startWith, templates]);

    // What the render shows, from the snapshot.
    const machine = s.machines.find((entry) => entry.id === s.target) ?? null;
    const machineName = machine?.name ?? '';
    const isOwnCode = isOwnCodeOf(s);
    const pickedTemplate = templates.find((template) => template.slug === s.picked) ?? null;
    const showUploadStrip = s.category === 'All' && s.query.trim() === '';
    const railOptions = [OWN_CODE, ...RAIL.map((option) => option.value)];

    const appTemplates = templates.filter((template) => template.kind === 'app');
    const appTemplateOptions: SelectMenuOption<string>[] = appTemplates.map((template) => ({
        value: template.slug,
        label: template.name,
    }));
    const setupOptions = ((): (SelectMenuOption<string> | SelectMenuGroup<string>)[] => {
        const labels: Record<string, string> = {
            'auto-build': trans('Railpack'),
            'custom-dockerfile': trans('Its Dockerfile'),
            'compose-file': trans('Its Compose file'),
            'docker-image': trans('A prebuilt image'),
        };
        const hints: Record<string, string> = {
            'auto-build': trans('works it out from the code'),
            'docker-image': trans('nothing is built'),
        };
        const generic = GENERIC.map((name) => templateBySlug(name))
            .filter((template): template is ServiceTemplate => template !== null)
            .map((template) => ({
                value: template.slug,
                label: labels[template.slug],
                hint: template.needsUpdate ? trans('needs a newer daemon') : hints[template.slug],
                disabled: Boolean(template.needsUpdate),
            }));
        const frameworks = appTemplates.filter((template) => !GENERIC.includes(template.slug)).map((template) => ({ value: template.slug, label: template.name }));

        return [
            { label: trans('From your code'), options: generic },
            {
                label: trans('ServerOS’s setup for a framework'),
                options: frameworks,
            },
        ];
    })();

    const branchOptions = ((): SelectMenuOption<string>[] => {
        const found = s.detection;

        if (!found || found.upload || s.branches?.repo !== found.repo) {
            return [];
        }

        const names = !found.branch || s.branches.names.includes(found.branch) ? s.branches.names : [found.branch, ...s.branches.names];

        return names.map((name) => ({ value: name, label: name }));
    })();

    const busy = s.packing || zip.uploading || s.scanning !== null;
    const canInspectSsh = s.capabilities?.canInspect ?? true;

    const uploadPhase = ((): { text: string; progress: number | null } | null => {
        if (s.packing) {
            return {
                text: trans('Packing :name…', { name: s.uploadName }),
                progress: s.packProgress,
            };
        }
        if (zip.uploading) {
            return zip.progress < 1
                ? {
                      text: trans('Uploading :name…', { name: s.uploadName }),
                      progress: zip.progress,
                  }
                : { text: trans('Looking inside…'), progress: null };
        }

        return null;
    })();

    const selected = s.selected;
    const form = s.form;
    const method = methodFor(s);
    const isAppLike = isAppLikeOf(s);
    const uploadSource = uploadSourceOf(s);
    const showFlags = showFlagsOf(s);
    const offersFree = offersFreeOf(s);
    const advancedChanged = changedCount(s.build, method, s.healthDefaults, buildOptionsOf(s));
    const canSwitchMachine = !backCloses && s.machines.length > 1;
    const replacesExisting = s.step === 'configure' && s.taken.services.includes(form.service);
    const portTaken = Boolean(selected?.portEditable) && selected?.kind === 'compose' && !replacesExisting && s.taken.ports.includes(Number(form.port));

    const errorFor = (key: string): string | undefined => s.errors[key];

    const shownFields = ((): TemplateField[] => {
        const fields = selected?.env ?? [];

        return isAppLike && !s.fieldsOpen ? fields.filter(needsInput) : fields;
    })();
    const filledFields = isAppLike && !s.fieldsOpen ? (selected?.env ?? []).filter((entry) => !needsInput(entry)) : [];
    const filledNames = ((): string => {
        const names = filledFields.map((entry) => entry.key);

        return names.length > 4
            ? trans(':names and :count more', {
                  names: names.slice(0, 3).join(', '),
                  count: String(names.length - 3),
              })
            : names.join(', ');
    })();

    const missingAcceptance = selected?.env.some((entry) => entry.accept && form.env[entry.key] !== true) ?? false;

    // Docker missing on the machine: install it from here (newer daemons).
    const showDocker = s.dockerMessage !== null || (s.capabilities?.docker.installed === false && s.capabilities.docker.canInstall);

    const followState = ((): 'live' | 'failed' | 'running' => {
        const state = s.followed?.state;
        if (state === 'succeeded') return 'live';
        if (['failed', 'timed_out', 'cancelled', 'refused'].includes(state ?? '')) {
            return 'failed';
        }

        return 'running';
    })();

    const result = s.result;
    const ssh = s.ssh;

    function setEnv(key: string, value: string | boolean): void {
        setForm({ env: { ...live.current.form.env, [key]: value } });
    }

    function copyButton(key: string, value: string, ariaLabel: string): ReactNode {
        return (
            <button type="button" className={iconButton} aria-label={ariaLabel} onClick={() => void copy(key, value)}>
                {s.copied === key ? <Check className="mi-pop size-3.5 text-status-live" strokeWidth={2.25} /> : <Copy className="mi-copy size-3.5" strokeWidth={1.75} />}
            </button>
        );
    }

    function secretList(generated: DeployResult['generated']): ReactNode {
        return (
            <div className="flex flex-col gap-2">
                <p className="text-fg-secondary">{trans('Save these now. ServerOS doesn’t keep them, so this is the only time you’ll see them.')}</p>
                <ul className="dash-card">
                    {generated.map((secret) => (
                        <li key={secret.key} className="flex items-center gap-3 border-t-[0.5px] border-edge-row px-3.5 py-2.5 first:border-t-0">
                            <span className="flex min-w-0 flex-1 flex-col">
                                <span className="text-[12px]/4 text-fg-muted">{secret.label}</span>
                                <span className="truncate font-ui-mono text-[13px]/5 text-fg-primary select-all">{secret.value}</span>
                            </span>
                            {copyButton(secret.key, secret.value, trans('Copy :label', { label: String(secret.label) }))}
                        </li>
                    ))}
                </ul>
            </div>
        );
    }

    const headerLive = s.step === 'done' || (s.step === 'follow' && followState === 'live');

    let title: string;
    if ((s.step === 'configure' || s.step === 'destination') && selected) {
        title =
            s.fromScan && s.detection
                ? trans('Deploy :name', {
                      name: s.detection.upload ? s.detection.upload.filename : repositoryLabel(s.detection.repo),
                  })
                : selected.kind === 'image'
                  ? trans('Run a Docker image')
                  : trans('Set up :name', {
                        name: selected.name,
                    });
    } else if (s.step === 'follow') {
        title =
            followState === 'live'
                ? trans(':service is live', {
                      service: form.service,
                  })
                : followState === 'failed'
                  ? trans(':service didn’t deploy', {
                        service: form.service,
                    })
                  : trans('Deploying :service', {
                        service: form.service,
                    });
    } else if (s.step === 'done' && result) {
        title = result.commit
            ? trans('Deploying :service at :commit', {
                  service: form.service,
                  commit: result.commit.slice(0, 7),
              })
            : trans('Deploying :service', {
                  service: form.service,
              });
    } else if (isOwnCode) {
        title = trans('Deploy your code');
    } else {
        title = trans('Deploy a service');
    }

    let description: string;
    if (s.step === 'destination') {
        description = trans('Choose where to install it.');
    } else if (s.step === 'configure' && selected) {
        description = s.fromScan ? trans('Check what ServerOS found, then deploy. Everything can be changed after.') : selected.description;
    } else if (s.step === 'follow') {
        description = followState === 'running' ? trans('On :machine. Closing this doesn’t stop it.', { machine: machineName }) : trans('On :machine.', { machine: machineName });
    } else if (s.step === 'done') {
        description = trans('Follow it in the Deployments tab. The first deploy pulls images, so give it a minute.');
    } else if (isOwnCode) {
        description = trans('Paste a repository and ServerOS works out how to build and run it.');
    } else if (machineName) {
        description = trans('Runs on :machine. Pick a service, or bring your own code.', { machine: machineName });
    } else {
        description = trans('Pick a service, or bring your own code.');
    }

    const close = () => onOpenChange?.(false);

    return (
        <DialogPrimitive.Root open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/[0.62] backdrop-blur-[3px] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
                <DialogPrimitive.Content
                    className="workspace-panel fixed top-1/2 left-1/2 z-50 flex h-[min(680px,calc(100dvh-2rem))] w-[min(920px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-clip rounded-[12px] border-[0.5px] border-[#e2e2e2] bg-white font-ui text-fg-primary shadow-[0_24px_48px_-12px_rgb(0_0_0/0.25),0_1px_2px_rgb(0_0_0/0.1)] outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.98] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98] dark:border-[#2c2c2c] dark:bg-[#161616] dark:shadow-[0_24px_48px_-12px_rgb(0_0_0/0.55),0_1px_2px_rgb(0_0_0/0.5)]"
                    onOpenAutoFocus={(event) => {
                        event.preventDefault();
                        focusFirst();
                    }}
                >
                    <input ref={fileInput} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={onPick} />
                    <input
                        ref={folderPicker}
                        type="file"
                        {...({ webkitdirectory: '' } as Record<string, string>)}
                        className="sr-only"
                        tabIndex={-1}
                        aria-hidden="true"
                        onChange={onPick}
                    />

                    {/* Header */}
                    <header className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-3 border-b-[0.5px] border-[#e8e8e8] py-[18px] pr-[18px] pl-5 dark:border-[#262626]">
                        {s.step === 'configure' || s.step === 'destination' ? (
                            <button type="button" className={iconButton} aria-label={backCloses ? trans('Back') : trans('Back to the library')} onClick={back}>
                                <ArrowLeft className="size-4" strokeWidth={1.75} />
                            </button>
                        ) : null}
                        <span
                            className={cn(
                                'flex size-[38px] shrink-0 items-center justify-center rounded-[7px] shadow-[0_1px_2px_rgb(0_0_0/0.08),0_0_0_0.5px_rgb(0_0_0/0.08)] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_3px_6px_-2px_rgb(0_0_0/0.35),0_1px_1.5px_rgb(0_0_0/0.55)]',
                                headerLive
                                    ? 'bg-[#3ec46d]/15 text-[#3ec46d]'
                                    : s.step === 'follow' && followState === 'failed'
                                      ? 'bg-status-down/12 text-status-down'
                                      : 'bg-[#f2f2f2] text-fg-tertiary dark:bg-[#222]',
                            )}
                            aria-hidden="true"
                        >
                            {headerLive ? (
                                <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                                    <path className="mi-draw" pathLength={1} d="M5 12.5 10 17.5 19 7" />
                                </svg>
                            ) : s.step === 'follow' && followState === 'failed' ? (
                                <CircleAlert className="size-[18px]" strokeWidth={2} />
                            ) : s.step === 'follow' ? (
                                <LoaderCircle className="size-[18px] animate-spin" strokeWidth={2} />
                            ) : (s.step === 'configure' || s.step === 'destination') && selected ? (
                                <TemplateLogo icon={selected.icon} />
                            ) : isOwnCode ? (
                                <FilledIcon name="code-fill" size={18} />
                            ) : (
                                <FilledIcon name="package-fill" size={18} />
                            )}
                        </span>
                        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-px">
                            <DialogPrimitive.Title className="truncate text-[15px]/[22px] font-medium tracking-[-0.01em] text-fg-primary">{title}</DialogPrimitive.Title>
                            <DialogPrimitive.Description className="truncate text-[13px]/[18px] tracking-[-0.005em] text-fg-tertiary">{description}</DialogPrimitive.Description>
                        </div>
                        {s.step === 'pick' ? (
                            <label className="order-last flex h-[34px] w-full items-center gap-2 rounded-[6px] border-[0.5px] border-[#dcdcdc] bg-[#f5f5f5] px-2.5 shadow-[inset_0_1px_2px_rgb(0_0_0/0.06)] focus-within:border-[#a3a3a3] sm:order-none sm:w-[272px] dark:border-[#2a2a2a] dark:bg-[#101010] dark:shadow-[inset_0_1px_2px_rgb(0_0_0/0.5)] dark:focus-within:border-[#4a4a4a]">
                                <FilledIcon name="search-fill" size={15} className="shrink-0 text-fg-tertiary" />
                                <span className="sr-only">{trans('Search services')}</span>
                                <input
                                    ref={searchInput}
                                    value={s.query}
                                    onChange={(event) => update({ query: event.target.value })}
                                    type="text"
                                    role="combobox"
                                    aria-expanded="true"
                                    aria-controls="deploy-catalogue"
                                    aria-activedescendant={s.picked && !isOwnCode ? `template-${s.picked}` : undefined}
                                    autoComplete="off"
                                    spellCheck={false}
                                    placeholder={trans('Search services')}
                                    className="h-full min-w-0 flex-1 bg-transparent text-[13px]/5 tracking-[-0.005em] text-fg-primary outline-none placeholder:text-fg-faint"
                                    onKeyDown={onSearchKeydown}
                                    onPaste={onSearchPaste}
                                />
                            </label>
                        ) : null}
                        <kbd
                            className="hidden shrink-0 rounded-[5px] border-[0.5px] border-[#dcdcdc] bg-[#f7f7f7] px-[7px] py-0.5 font-ui-mono text-[11px]/4 text-fg-tertiary shadow-[0_1px_1.5px_rgb(0_0_0/0.08)] sm:block dark:border-[#333] dark:bg-[#1f1f1f] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_1px_1.5px_rgb(0_0_0/0.5)]"
                            aria-hidden="true"
                        >
                            Esc
                        </kbd>
                    </header>

                    {/* Pick: rail + your own code or the catalogue */}
                    {s.step === 'pick' ? (
                        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
                            <div className="flex shrink-0 gap-1 overflow-x-auto border-b-[0.5px] border-[#e8e8e8] px-3 py-2 sm:hidden dark:border-[#262626]" role="group" aria-label={trans('Category')}>
                                {railOptions.map((option) => (
                                    <button
                                        key={option}
                                        type="button"
                                        className="h-7 shrink-0 cursor-pointer rounded-[6px] px-2.5 text-[12.5px]/4 font-medium whitespace-nowrap text-fg-tertiary aria-pressed:bg-[#f2f2f2] aria-pressed:text-fg-primary dark:aria-pressed:bg-[#212121]"
                                        aria-pressed={s.category === option}
                                        onClick={() => update({ category: option })}
                                    >
                                        {railLabel(option)}
                                    </button>
                                ))}
                            </div>
                            <CategoryRail value={s.category} onValueChange={(value) => update({ category: value })} counts={counts} />

                            <div id="deploy-catalogue" className="min-h-0 min-w-0 flex-1 overflow-y-auto">
                                {!isOwnCode && looksLikeRepository(s.query) ? (
                                    <div className="flex flex-col items-center gap-1 px-5 py-16 text-center">
                                        <p className="text-[13px]/5 font-medium text-fg-primary">{trans('Deploy this repository?')}</p>
                                        <p className="text-[12.5px]/4 text-fg-muted">{trans('Press Enter and ServerOS looks inside it, then sets it up.')}</p>
                                    </div>
                                ) : !isOwnCode ? (
                                    <TemplateCatalogue
                                        groups={groups}
                                        picked={s.picked}
                                        showUpload={showUploadStrip}
                                        query={s.query}
                                        onPick={(template) => update({ picked: template.slug })}
                                        onChoose={(template) => choose(template)}
                                        onSeeAll={seeAll}
                                        onDrop={(transfer) => void onDrop(transfer)}
                                        onChooseFiles={() => fileInput.current?.click()}
                                    />
                                ) : (
                                    /* Your own code */
                                    <div
                                        className="relative flex min-h-full flex-col gap-4 px-5 pt-5 pb-5"
                                        onDragEnter={(event) => {
                                            event.preventDefault();
                                            onDragEnter();
                                        }}
                                        onDragOver={(event) => event.preventDefault()}
                                        onDragLeave={(event) => {
                                            event.preventDefault();
                                            update({ dragging: Math.max(0, live.current.dragging - 1) });
                                        }}
                                        onDrop={(event) => {
                                            event.preventDefault();
                                            void onDrop(event.dataTransfer);
                                        }}
                                    >
                                        {ssh ? (
                                            /* SSH: a deploy key for a private repository */
                                            <div className="flex flex-col gap-3 rounded-[10px] border-[0.5px] border-[#e2e2e2] bg-[#fafafa] p-4 text-[13px]/5 dark:border-[#2a2a2a] dark:bg-[#1a1a1a]">
                                                <p className="break-all text-fg-secondary">
                                                    {trans(
                                                        ':repo is read over SSH. The machine makes a deploy key for the app, you add it to the repository, then the machine reads it with that key.',
                                                        { repo: ssh.repo },
                                                    )}
                                                </p>
                                                <div className="flex flex-col gap-1.5">
                                                    <label htmlFor="ssh-service" className={label}>
                                                        {trans('App name')}
                                                    </label>
                                                    <div className={field}>
                                                        <TrimmedInput
                                                            id="ssh-service"
                                                            value={ssh.service}
                                                            onValueChange={(value) => {
                                                                const current = live.current.ssh;
                                                                if (!current) return;
                                                                current.service = value;
                                                                commitSsh();
                                                            }}
                                                            maxLength={63}
                                                            pattern="[a-z][a-z0-9\-]*"
                                                            className="font-ui-mono"
                                                            disabled={!!ssh.publicKey || ssh.busy !== null}
                                                        />
                                                    </div>
                                                </div>
                                                {ssh.publicKey ? (
                                                    <>
                                                        <div className="flex flex-col gap-1.5">
                                                            <span className={label}>{trans('Deploy key')}</span>
                                                            <div className="flex items-start gap-2">
                                                                <code className="min-w-0 flex-1 rounded-[7px] border-[0.5px] border-edge-field bg-surface-field p-2 font-ui-mono text-[11.5px]/4 break-all text-fg-secondary">
                                                                    {ssh.publicKey}
                                                                </code>
                                                                {copyButton('ssh-key', ssh.publicKey, trans('Copy the deploy key'))}
                                                            </div>
                                                            <p className={hint}>
                                                                {trans(
                                                                    'Add it to the repository as a read-only deploy key: Settings → Deploy keys on GitHub and Gitea, Settings → Repository → Deploy keys on GitLab, Repository settings → Access keys on Bitbucket.',
                                                                )}
                                                            </p>
                                                        </div>
                                                        <div className="flex flex-col gap-1.5">
                                                            <label htmlFor="ssh-branch" className={label}>
                                                                {trans('Branch')}
                                                                <span className="font-normal text-fg-faint">{' ' + trans('(empty for the default one)')}</span>
                                                            </label>
                                                            <div className={field}>
                                                                <TrimmedInput
                                                                    id="ssh-branch"
                                                                    value={ssh.branch}
                                                                    onValueChange={(value) => {
                                                                        const current = live.current.ssh;
                                                                        if (!current) return;
                                                                        current.branch = value;
                                                                        commitSsh();
                                                                    }}
                                                                    className="font-ui-mono"
                                                                    placeholder={trans('main')}
                                                                    autoComplete="off"
                                                                    spellCheck={false}
                                                                    onKeyDown={(event) => {
                                                                        if (event.key !== 'Enter') return;
                                                                        event.preventDefault();
                                                                        void (canInspectSsh ? inspectSsh() : lookUpBranch());
                                                                    }}
                                                                />
                                                            </div>
                                                        </div>
                                                        {!canInspectSsh && ssh.commit ? (
                                                            <>
                                                                <p className="text-fg-secondary">
                                                                    {trans('Found :ref at :commit.', {
                                                                        ref: (ssh.ref ?? '').replace(/^refs\/(heads|tags)\//, ''),
                                                                        commit: ssh.commit.slice(0, 7),
                                                                    })}
                                                                </p>
                                                                <div className="flex flex-col gap-1.5">
                                                                    <label htmlFor="ssh-setup" className={label}>
                                                                        {trans('Setup')}
                                                                    </label>
                                                                    <SelectMenu
                                                                        id="ssh-setup"
                                                                        value={s.sshSetup}
                                                                        onValueChange={(value: string) => update({ sshSetup: value })}
                                                                        options={appTemplateOptions}
                                                                        placeholder={trans('Choose a setup')}
                                                                        className={select}
                                                                    />
                                                                </div>
                                                            </>
                                                        ) : null}
                                                    </>
                                                ) : null}
                                                {ssh.error ? (
                                                    <p className={error} role="alert">
                                                        {ssh.error}
                                                    </p>
                                                ) : null}
                                                {s.scanning && ssh.busy === 'inspect' ? (
                                                    <p className={cn('flex items-center gap-1.5', hint)}>
                                                        <LoaderCircle className="size-3.5 animate-spin" strokeWidth={1.75} aria-hidden="true" />
                                                        {trans(':machine is reading it, which can take a minute.', { machine: machineName })}
                                                    </p>
                                                ) : null}
                                                <div className="flex justify-end">
                                                    <DashButton
                                                        size="sm"
                                                        label={trans('Use another repository')}
                                                        onClick={() => {
                                                            resetOwnCode();
                                                            update({ repoInput: '' });
                                                            nextTick(() => repoField.current?.focus());
                                                        }}
                                                    />
                                                </div>
                                            </div>
                                        ) : s.scanning || uploadPhase ? (
                                            /* Looking inside */
                                            <div
                                                className="flex items-center gap-3 rounded-[10px] border-[0.5px] border-[#e2e2e2] bg-[#fafafa] px-4 py-3.5 dark:border-[#2a2a2a] dark:bg-[#1a1a1a]"
                                                role="status"
                                                aria-live="polite"
                                            >
                                                <LoaderCircle className="size-4 shrink-0 animate-spin text-fg-muted" strokeWidth={2} aria-hidden="true" />
                                                <div className="flex min-w-0 flex-1 flex-col gap-1">
                                                    <p className="truncate text-[13px]/5 font-medium text-fg-primary">
                                                        {uploadPhase
                                                            ? uploadPhase.text
                                                            : trans('Looking inside :repo…', {
                                                                  repo: s.scanning?.label ?? '',
                                                              })}
                                                    </p>
                                                    {uploadPhase?.progress !== null && uploadPhase?.progress !== undefined ? (
                                                        <div className="h-1 overflow-hidden rounded-full bg-black/6 dark:bg-white/8">
                                                            <div
                                                                className="h-full rounded-full bg-dash-blue transition-[width] duration-300"
                                                                style={{
                                                                    width: `${Math.round(uploadPhase.progress * 100)}%`,
                                                                }}
                                                            />
                                                        </div>
                                                    ) : (
                                                        <p className={hint}>
                                                            {s.scanning?.viaMachine
                                                                ? trans(':machine fetches it to read it, which can take a minute.', { machine: machineName })
                                                                : trans('Reading how it’s built, its port and its settings.')}
                                                        </p>
                                                    )}
                                                </div>
                                                {s.scanning ? <DashButton size="sm" label={trans('Cancel')} onClick={cancelScan} /> : null}
                                            </div>
                                        ) : (
                                            <>
                                                <form
                                                    className="flex flex-col gap-1.5"
                                                    onSubmit={(event) => {
                                                        event.preventDefault();
                                                        submitRepo();
                                                    }}
                                                >
                                                    <label htmlFor="deploy-repo-input" className={label}>
                                                        {trans('Repository')}
                                                    </label>
                                                    <div className={cn(field, 'h-[38px]!')}>
                                                        <FilledIcon name="branch-fill" size={15} className="shrink-0 text-fg-muted" />
                                                        <input
                                                            id="deploy-repo-input"
                                                            ref={repoField}
                                                            value={s.repoInput}
                                                            onChange={(event) => update({ repoInput: event.target.value, detectError: null })}
                                                            type="text"
                                                            inputMode="url"
                                                            autoComplete="off"
                                                            spellCheck={false}
                                                            placeholder={
                                                                s.gitlab?.connected
                                                                    ? trans('Search repos, or paste a URL')
                                                                    : s.github?.connected
                                                                      ? trans('Paste a link, or search your GitHub repositories')
                                                                      : 'https://github.com/you/app'
                                                            }
                                                            className="font-ui-mono text-[12.5px]"
                                                        />
                                                    </div>
                                                    {s.detectError ? (
                                                        <p className={error} role="alert">
                                                            {s.detectError}
                                                        </p>
                                                    ) : (
                                                        <p className={hint}>
                                                            {s.gitlab?.connected
                                                                ? trans(
                                                                      'GitHub, GitLab, Gitea, Bitbucket or your own git server. For a private one elsewhere, paste its SSH address, like git@git.example.com:you/app.git.',
                                                                  )
                                                                : trans(
                                                                      'GitHub, GitLab, Gitea, Bitbucket or your own git server. For a private one elsewhere, paste its SSH address, like git@gitlab.com:you/app.git.',
                                                                  )}
                                                        </p>
                                                    )}
                                                </form>

                                                {page.props.githubApp || s.gitlab?.connected ? (
                                                    <RepoList
                                                        query={s.repoInput}
                                                        onQueryChange={(value) => update({ repoInput: value })}
                                                        searchless
                                                        github={s.github}
                                                        gitlab={s.gitlab}
                                                        available={page.props.githubApp}
                                                        connectUrl={workspacePath('/settings/github/connect')}
                                                        gitlabConnectUrl={workspacePath('/integrations')}
                                                        busy={null}
                                                        disabled={busy}
                                                        onImport={importRepository}
                                                    />
                                                ) : null}

                                                <div className="mt-1 flex flex-col gap-2">
                                                    <h3 className={sectionTitle}>{trans('Or')}</h3>
                                                    <div className="grid gap-2 sm:grid-cols-2">
                                                        <div
                                                            className={cn(
                                                                'flex items-center gap-3 rounded-[8px] border-[0.5px] px-3 py-2.5 transition-colors',
                                                                s.dragging
                                                                    ? 'border-[rgb(77_123_255/0.9)] bg-[rgb(51_97_255/0.06)]'
                                                                    : 'border-[#e2e2e2] bg-white dark:border-[#2a2a2a] dark:bg-[#1c1c1c]',
                                                            )}
                                                        >
                                                            <span
                                                                className="flex size-8 shrink-0 items-center justify-center rounded-[6px] bg-[#f2f2f2] text-fg-secondary shadow-[0_1px_1.5px_rgb(0_0_0/0.08)] dark:bg-[#262626]"
                                                                aria-hidden="true"
                                                            >
                                                                <FilledIcon name="upload-fill" />
                                                            </span>
                                                            <span className="flex min-w-0 flex-1 flex-col">
                                                                <span className="text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{trans('Upload a folder or .zip')}</span>
                                                                <span className="truncate text-[12px]/4 text-fg-muted">{trans('Or drop it here')}</span>
                                                            </span>
                                                            <DropdownMenu>
                                                                <DropdownMenuTrigger asChild>
                                                                    <DashButton size="sm" label={trans('Choose')} />
                                                                </DropdownMenuTrigger>
                                                                <DropdownMenuContent className="ds-modal min-w-40 font-ui" align="end">
                                                                    <DropdownMenuItem onSelect={() => folderPicker.current?.click()}>{trans('A folder')}</DropdownMenuItem>
                                                                    <DropdownMenuItem onSelect={() => fileInput.current?.click()}>{trans('Files or a .zip')}</DropdownMenuItem>
                                                                </DropdownMenuContent>
                                                            </DropdownMenu>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            className="flex cursor-pointer items-center gap-3 rounded-[8px] border-[0.5px] border-[#e2e2e2] bg-white px-3 py-2.5 text-left transition-colors hover:bg-[#fafafa] focus-visible:outline-2 focus-visible:outline-(--ds-ring) dark:border-[#2a2a2a] dark:bg-[#1c1c1c] dark:hover:bg-[#202020]"
                                                            onClick={() => choose(templateBySlug('docker-image'))}
                                                        >
                                                            <span
                                                                className="flex size-8 shrink-0 items-center justify-center rounded-[6px] bg-[#f2f2f2] shadow-[0_1px_1.5px_rgb(0_0_0/0.08)] dark:bg-[#262626]"
                                                                aria-hidden="true"
                                                            >
                                                                <TemplateLogo icon="docker" size={17} />
                                                            </span>
                                                            <span className="flex min-w-0 flex-1 flex-col">
                                                                <span className="text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{trans('Run a Docker image')}</span>
                                                                <span className="truncate text-[12px]/4 text-fg-muted">{trans('From Docker Hub or any registry')}</span>
                                                            </span>
                                                            <FilledIcon name="chevron-right" size={14} className="shrink-0 text-fg-faint" />
                                                        </button>
                                                    </div>
                                                </div>
                                            </>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    ) : s.step === 'destination' && selected ? (
                        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
                            <div className="mx-auto flex max-w-[640px] flex-col gap-5">
                                <section className="flex flex-col gap-3 rounded-lg border border-(--ds-border) p-4">
                                    <div className="flex items-center gap-2">
                                        <BrandLogo name="cloudflare" size={20} />
                                        <h3 className="text-[14px]/5 font-medium">{trans('Install to Cloudflare')}</h3>
                                    </div>
                                    {selected.cloudflareNotes ? <p className="text-[13px]/5 text-fg-tertiary">{trans(selected.cloudflareNotes)}</p> : null}
                                    <DashButton variant="primary" className="self-start" href={selected.cloudflareUrl ?? undefined} label={trans('Deploy to Cloudflare')} external />
                                </section>
                                <section className="flex flex-col gap-3 rounded-lg border border-(--ds-border) p-4">
                                    <h3 className="text-[14px]/5 font-medium">{trans('Install on your server')}</h3>
                                    <p className="text-[13px]/5 text-fg-tertiary">{trans(selected.description)}</p>
                                    {(selected.setupWarnings ?? []).map((warning) => (
                                        <p key={warning} className="text-[12px]/5 text-fg-muted">
                                            {trans(warning)}
                                        </p>
                                    ))}
                                    <DashButton variant="primary" className="self-start" label={trans('Set up on your server')} onClick={() => choose(selected, null, true)} />
                                </section>
                            </div>
                        </div>
                    ) : s.step === 'configure' && selected ? (
                        /* Configure */
                        <form
                            id="deploy-configure"
                            className="min-h-0 flex-1 overflow-y-auto"
                            noValidate
                            onSubmit={(event) => {
                                event.preventDefault();
                                void deploy();
                            }}
                        >
                            <div className="mx-auto flex w-full max-w-[640px] flex-col gap-5 px-5 py-5">
                                {showDocker ? <DockerInstall machineId={s.target} machineName={machineName} message={s.dockerMessage} onInstalled={dockerInstalled} /> : null}

                                {(selected.setupWarnings ?? []).map((warning) => (
                                    <p key={warning} className="text-[12px]/5 text-fg-muted">
                                        {trans(warning)}
                                    </p>
                                ))}

                                {selected.needsUpdate ? (
                                    <p className="rounded-[8px] border-[0.5px] border-status-pending/30 bg-status-pending/8 px-3 py-2 text-[12.5px]/4 text-fg-secondary">
                                        {trans('The ServerOS daemon on :machine is too old for this. It updates itself, or run “sudo serverosd update” on it.', { machine: machineName })}
                                    </p>
                                ) : null}

                                {s.fromScan && s.detection && selected.kind === 'app' ? (
                                    <ScanSummary
                                        importExample={s.importExample}
                                        onImportExampleChange={(value) => update({ importExample: value })}
                                        detection={s.detection}
                                        method={method}
                                        setupName={selected.name}
                                        icon={selected.icon}
                                        port={form.port}
                                        canDeployBuild={canDeployBuild}
                                        branchOptions={branchOptions}
                                        busy={busy}
                                        composeFile={form.compose_file}
                                        onRescan={rescan}
                                        onChangeBuild={openAdvanced}
                                    />
                                ) : null}
                                {s.fromScan && s.detectError ? <p className={error}>{s.detectError}</p> : !isAppLike && selected.notes ? <p className={hint}>{selected.notes}</p> : null}

                                {/* A prebuilt image */}
                                {selected.kind === 'image' ? (
                                    <div className="flex flex-col gap-1.5">
                                        <label htmlFor="deploy-image" className={label}>
                                            {trans('Image')}
                                        </label>
                                        <div className={field}>
                                            <TrimmedInput
                                                id="deploy-image"
                                                value={s.build.image}
                                                onValueChange={(value) => update({ build: { ...live.current.build, image: value } })}
                                                className="font-ui-mono"
                                                placeholder="ghcr.io/you/app:1.4"
                                                autoComplete="off"
                                                spellCheck={false}
                                            />
                                        </div>
                                        {errorFor('build.image') ? <p className={error}>{errorFor('build.image')}</p> : null}
                                        <p className={hint}>
                                            {trans('Like nginx:alpine or ghcr.io/you/app:1.4.') + ' '}
                                            <a
                                                href={onWorkspace(settingsRoutes.general(slug)).url}
                                                target="_blank"
                                                className="text-fg-secondary underline decoration-fg-faint underline-offset-2 hover:text-fg-primary"
                                            >
                                                {trans('A private one needs its registry’s login in Settings.')}
                                            </a>
                                        </p>
                                    </div>
                                ) : null}

                                {/* From the library: the repository by hand */}
                                {selected.kind === 'app' && !s.fromScan ? (
                                    uploadSource ? (
                                        <div className="flex flex-col gap-1.5">
                                            <span className={label}>{trans('Code')}</span>
                                            <div className="dash-field bg-surface-field-readonly text-fg-secondary">
                                                <FilledIcon name="zip-fill" className="shrink-0 text-fg-muted" />
                                                <span className="min-w-0 truncate">
                                                    {trans(':name, :count files, uploaded', {
                                                        name: uploadSource.filename,
                                                        count: String(uploadSource.files),
                                                    })}
                                                </span>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
                                            <div className="flex flex-col gap-1.5">
                                                <label htmlFor="deploy-repo" className={label}>
                                                    {trans('Git repository')}
                                                </label>
                                                <div className={field}>
                                                    <TrimmedInput
                                                        id="deploy-repo"
                                                        value={form.repo}
                                                        onValueChange={(value) => setForm({ repo: value })}
                                                        type="text"
                                                        inputMode="url"
                                                        required
                                                        readOnly={s.lockedService}
                                                        className="font-ui-mono text-[12.5px]"
                                                        placeholder="https://github.com/you/app"
                                                        autoComplete="off"
                                                        spellCheck={false}
                                                    />
                                                </div>
                                                {errorFor('repo') ? (
                                                    <p className={error}>{errorFor('repo')}</p>
                                                ) : (
                                                    <p className={hint}>{trans('An HTTPS address, or an SSH one like git@gitlab.com:you/app.git for a private repository.')}</p>
                                                )}
                                            </div>
                                            <div className="flex flex-col gap-1.5">
                                                <label htmlFor="deploy-commit" className={label}>
                                                    {trans('Branch, tag or commit')}
                                                </label>
                                                <div className={field}>
                                                    <TrimmedInput
                                                        id="deploy-commit"
                                                        value={form.commit}
                                                        onValueChange={(value) => setForm({ commit: value })}
                                                        maxLength={255}
                                                        readOnly={s.lockedService}
                                                        placeholder={trans('Default branch')}
                                                        className="font-ui-mono"
                                                    />
                                                </div>
                                                {errorFor('commit') ? <p className={error}>{errorFor('commit')}</p> : null}
                                            </div>
                                        </div>
                                    )
                                ) : null}
                                {s.fromScan && (errorFor('repo') || errorFor('commit') || errorFor('branch')) ? (
                                    <p className={error}>{errorFor('repo') ?? errorFor('commit') ?? errorFor('branch')}</p>
                                ) : null}

                                <div className="grid gap-4 sm:grid-cols-2">
                                    <div className="flex flex-col gap-1.5">
                                        <label htmlFor="deploy-service" className={label}>
                                            {isAppLike ? trans('Name') : trans('Service name')}
                                        </label>
                                        <div className={field}>
                                            <TrimmedInput
                                                id="deploy-service"
                                                value={form.service}
                                                onValueChange={(value) => setForm({ service: value })}
                                                readOnly={s.lockedService}
                                                title={s.lockedService ? trans('The deploy key belongs to this name.') : undefined}
                                                required
                                                maxLength={63}
                                                pattern="[a-z][a-z0-9\-]*"
                                                className="font-ui-mono"
                                            />
                                        </div>
                                        {errorFor('service') ? (
                                            <p className={error}>{errorFor('service')}</p>
                                        ) : replacesExisting ? (
                                            <p className={hint}>
                                                {trans(
                                                    ':service is already on this machine. Deploying with this name replaces it and keeps its data. Pick another name to add a second one.',
                                                    { service: form.service },
                                                )}
                                            </p>
                                        ) : null}
                                    </div>
                                    {selected.portEditable && selected.kind === 'compose' ? (
                                        <div className="flex flex-col gap-1.5">
                                            <label htmlFor="deploy-port" className={label}>
                                                {trans('Port on this machine')}
                                            </label>
                                            <div className={field}>
                                                <input
                                                    id="deploy-port"
                                                    value={form.port}
                                                    onChange={(event) => setForm({ port: asNumber(event.target.value) })}
                                                    type="number"
                                                    min="1"
                                                    max="65535"
                                                    className="tabular-nums"
                                                />
                                            </div>
                                            {errorFor('port') ? (
                                                <p className={error}>{errorFor('port')}</p>
                                            ) : portTaken ? (
                                                <p className={hint}>{trans('Something on this machine already uses port :port.', { port: String(form.port) })}</p>
                                            ) : null}
                                        </div>
                                    ) : null}
                                </div>

                                {selected.web ? (
                                    <AddressField
                                        mode={s.addressMode}
                                        onModeChange={(value) => update({ addressMode: value })}
                                        domain={form.domain}
                                        onDomainChange={(value) => setForm({ domain: value })}
                                        wildcard={form.wildcard}
                                        onWildcardChange={(value) => setForm({ wildcard: value })}
                                        proxy={form.proxy}
                                        onProxyChange={(value) => setForm({ proxy: value })}
                                        https={form.https}
                                        onHttpsChange={(value) => setForm({ https: value })}
                                        machineId={s.target}
                                        service={form.service}
                                        freeAddress={s.freeAddress}
                                        offersFree={offersFree}
                                        machineProxy={s.machineProxy}
                                        canChooseProxy={s.canChooseProxy}
                                        canChooseHttps={s.canChooseHttps}
                                        canUseExternalProxy={s.canUseExternalProxy}
                                        takenDomains={s.capabilities?.domains ?? []}
                                        errors={s.errors}
                                    />
                                ) : null}

                                {/* Settings: the template's own, and for an app a .env, each for the build, the running app or both */}
                                {selected.env.length || isAppLike ? (
                                    <section className="flex flex-col gap-3" aria-labelledby="deploy-settings">
                                        <h3 id="deploy-settings" className={sectionTitle}>
                                            {trans('Settings')}
                                        </h3>
                                        {filledFields.length ? (
                                            <p className={hint}>
                                                {trans('ServerOS fills in :names for :name.', {
                                                    names: filledNames,
                                                    name: selected.name,
                                                }) + ' '}
                                                <button type="button" className={linkButton} onClick={() => update({ fieldsOpen: true })}>
                                                    {trans('Change them')}
                                                </button>
                                            </p>
                                        ) : null}
                                        {shownFields.map((entry) => (
                                            <Fragment key={entry.key}>
                                                {entry.accept ? (
                                                    <label className="flex cursor-pointer items-start gap-2.5 text-[13px]/5 text-fg-secondary select-none">
                                                        <DashCheckbox
                                                            value={form.env[entry.key] as boolean}
                                                            onValueChange={(value) => setEnv(entry.key, value)}
                                                            className="mt-[3px]"
                                                            label={entry.label}
                                                        />
                                                        <span>{entry.label}</span>
                                                    </label>
                                                ) : (
                                                    <div className="flex flex-col gap-1.5">
                                                        <label htmlFor={`deploy-env-${entry.key}`} className={label}>
                                                            {entry.label}{' '}
                                                            <span className="ml-1 font-ui-mono text-[11px] font-normal text-fg-faint">{entry.key}</span>
                                                        </label>
                                                        <div className={field}>
                                                            <input
                                                                id={`deploy-env-${entry.key}`}
                                                                value={(form.env[entry.key] as string | undefined) ?? ''}
                                                                onChange={(event) => setEnv(entry.key, event.target.value)}
                                                                placeholder={entry.generated ? trans('Generated on deploy') : undefined}
                                                                autoComplete="off"
                                                                spellCheck={false}
                                                            />
                                                        </div>
                                                        {entry.hint ? <p className={hint}>{entry.hint}</p> : null}
                                                    </div>
                                                )}
                                                {errorFor(`env.${entry.key}`) ? <p className={error}>{errorFor(`env.${entry.key}`)}</p> : null}
                                            </Fragment>
                                        ))}
                                        {isAppLike ? (
                                            <EnvRows
                                                value={s.envRows}
                                                onValueChange={(rows) => update({ envRows: rows })}
                                                flags={showFlags}
                                                compose={method === 'compose'}
                                                error={errorFor('extra_env') ?? errorFor('env_flags')}
                                            />
                                        ) : null}
                                    </section>
                                ) : null}

                                {/* Everything else, with defaults that work */}
                                {isAppLike ? (
                                    <section id="deploy-advanced" className="flex scroll-mt-4 flex-col gap-4 border-t-[0.5px] border-[#ececec] pt-4 dark:border-[#262626]">
                                        <button
                                            type="button"
                                            className="group flex cursor-pointer items-center gap-2 text-left"
                                            aria-expanded={s.advancedOpen}
                                            aria-controls="deploy-advanced-fields"
                                            onClick={() => update({ advancedOpen: !live.current.advancedOpen })}
                                        >
                                            <FilledIcon
                                                name="chevron-right"
                                                size={14}
                                                className={cn('shrink-0 text-fg-muted transition-transform duration-150', s.advancedOpen && 'rotate-90')}
                                            />
                                            <span className="text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Advanced')}</span>
                                            <span className="min-w-0 truncate text-[12.5px]/4 text-fg-muted">
                                                {advancedChanged
                                                    ? trans(':count changed', {
                                                          count: String(advancedChanged),
                                                      })
                                                    : selected.kind === 'image'
                                                      ? trans('Port, health check, volumes, commands')
                                                      : trans('Build, port, health check, volumes, commands')}
                                            </span>
                                        </button>
                                        <div id="deploy-advanced-fields" className="flex flex-col gap-4" style={s.advancedOpen ? undefined : { display: 'none' }}>
                                            <BuildFields
                                                build={s.build}
                                                onBuildChange={(next) => update({ build: next })}
                                                port={form.port}
                                                onPortChange={(value) => setForm({ port: value })}
                                                setup={selected.slug}
                                                onSetupChange={changeSetup}
                                                method={method}
                                                setupOptions={selected.kind === 'app' || s.fromScan ? setupOptions : []}
                                                canDeployBuild={canDeployBuild}
                                                machineName={machineName}
                                                web={selected.web}
                                                portEditable={selected.portEditable}
                                                portPlaceholder={
                                                    method === 'image'
                                                        ? trans('The one it exposes')
                                                        : method === 'compose'
                                                          ? trans('The one it publishes')
                                                          : method === 'dockerfile'
                                                            ? trans('Its EXPOSE, or 80')
                                                            : ''
                                                }
                                                portNote={
                                                    !selected.portEditable
                                                        ? trans('Set by ServerOS’s :name setup.', { name: selected.name })
                                                        : method === 'railpack'
                                                          ? trans('ServerOS sets PORT to it. Listen on it, on 0.0.0.0.')
                                                          : null
                                                }
                                                upload={uploadSource !== null}
                                                railpack={s.detection?.railpack ?? null}
                                                errors={s.errors}
                                            />
                                            {selected.notes ? <p className={hint}>{selected.notes}</p> : null}
                                        </div>
                                    </section>
                                ) : null}

                                {errorFor('form') || errorFor('template') ? (
                                    <p className={error} role="alert">
                                        {errorFor('form') ?? errorFor('template')}
                                    </p>
                                ) : null}
                            </div>
                        </form>
                    ) : s.step === 'follow' && result && s.followJob ? (
                        /* Follow the deploy */
                        <div className="min-h-0 flex-1 overflow-y-auto">
                            <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4 px-5 py-5 text-[13px]/5">
                                {result.generated.length ? secretList(result.generated) : null}
                                {result.kept?.length ? (
                                    <p className="text-fg-muted">
                                        {trans('Kept :keys from the last deploy, so what’s already stored and connected keeps working.', { keys: result.kept.join(', ') })}
                                    </p>
                                ) : null}
                                <DeployFollow
                                    machineId={result.machineId ?? s.target}
                                    machineName={machineName}
                                    service={form.service}
                                    jobId={s.followJob}
                                    url={result.url}
                                    onUpdate={(job) => update({ followed: job })}
                                    onRetried={(id) => update({ followJob: id })}
                                />
                            </div>
                        </div>
                    ) : s.step === 'done' && result ? (
                        /* Done: a ready-made service */
                        <div className="min-h-0 flex-1 overflow-y-auto">
                            <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4 px-5 py-5 text-[13px]/5">
                                {result.kept?.length ? (
                                    <p className="text-fg-secondary">
                                        {trans('Kept :keys from the last deploy, so what’s already stored and connected keeps working.', { keys: result.kept.join(', ') })}
                                    </p>
                                ) : null}
                                {result.generated.length ? secretList(result.generated) : null}

                                {(form.proxy || s.machineProxy) === 'none' && result.domain ? (
                                    <p className="text-fg-muted">
                                        {result.localUrl || result.port
                                            ? trans(
                                                  'ServerOS will not put it on a reverse proxy. It listens on this machine at :address. Point your tunnel or proxy there.',
                                                  {
                                                      address: result.localUrl ?? `http://127.0.0.1:${result.port}`,
                                                  },
                                              )
                                            : trans(
                                                  'ServerOS won’t install or start a reverse proxy, or stop the one already on this machine. Point your tunnel or proxy at the app’s port.',
                                              )}
                                    </p>
                                ) : result.url ? (
                                    <p className="text-fg-muted">
                                        {trans('It will answer at') + ' '}
                                        <span className="font-ui-mono text-fg-primary">{result.url}</span>
                                    </p>
                                ) : null}
                                {(form.proxy || s.machineProxy) !== 'none' && result.url?.startsWith('https://') ? (
                                    <p className="flex items-start gap-1.5 text-fg-muted">
                                        <LockKeyhole className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                                        {trans('The proxy on the machine gets the certificate and redirects HTTP to HTTPS, as soon as the domain points here.')}
                                    </p>
                                ) : null}
                                {!result.url && result.localUrl ? (
                                    <div className="flex flex-col gap-2 text-fg-muted">
                                        <p>
                                            {trans('With no domain it only listens on the machine itself, at') + ' '}
                                            <span className="font-ui-mono text-fg-primary">{result.localUrl}</span>
                                            {trans('. Add a domain to open it from anywhere, or reach it from your computer through an SSH tunnel, then open that address:')}
                                        </p>
                                        {result.tunnel ? (
                                            <div className="dash-field h-auto! py-1 pr-1">
                                                <code className="min-w-0 flex-1 truncate font-ui-mono text-[12px]/5 text-fg-primary select-all">{result.tunnel}</code>
                                                {copyButton('tunnel', result.tunnel, trans('Copy the SSH tunnel command'))}
                                            </div>
                                        ) : null}
                                    </div>
                                ) : null}
                                {result.notes ? <p className="text-fg-muted">{result.notes}</p> : null}
                            </div>
                        </div>
                    ) : null}

                    {/* Footer */}
                    <footer className="flex h-[60px] shrink-0 items-center gap-2.5 border-t-[0.5px] border-[#e8e8e8] bg-[#fafafa] pr-3.5 pl-5 dark:border-[#262626] dark:bg-[#151515]">
                        {s.step === 'destination' ? <p className="text-[12px]/5 text-fg-muted">{trans('Cloudflare setup opens in a new tab.')}</p> : null}
                        {s.step === 'pick' || s.step === 'configure' ? (
                            <>
                                {s.step === 'configure' && selected ? (
                                    <>
                                        <span className="hidden size-[26px] shrink-0 items-center justify-center rounded-[6px] bg-[#f0f0f0] shadow-[0_1px_1.5px_rgb(0_0_0/0.08)] min-[560px]:flex dark:bg-[#2d2d2d] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_1px_1.5px_rgb(0_0_0/0.5)]">
                                            <TemplateLogo icon={selected.icon} size={16} />
                                        </span>
                                        <span className="hidden min-w-0 truncate font-ui-mono text-[12.5px]/5 text-fg-primary min-[560px]:block">{form.service || selected.name}</span>
                                    </>
                                ) : !isOwnCode && pickedTemplate ? (
                                    <>
                                        <span className="hidden size-[26px] shrink-0 items-center justify-center rounded-[6px] bg-[#f0f0f0] shadow-[0_1px_1.5px_rgb(0_0_0/0.08)] min-[560px]:flex dark:bg-[#2d2d2d] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_1px_1.5px_rgb(0_0_0/0.5)]">
                                            <TemplateLogo icon={pickedTemplate.icon} size={16} />
                                        </span>
                                        <span className="hidden min-w-0 truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary min-[560px]:block">{pickedTemplate.name}</span>
                                    </>
                                ) : null}
                                <span className="hidden shrink-0 text-[13px]/5 tracking-[-0.005em] text-fg-tertiary min-[700px]:block">
                                    {s.step === 'pick' && isOwnCode ? trans('Deploys to') : trans('will run on')}
                                </span>
                                {canSwitchMachine && !s.lockedService && !busy ? (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <PickerButton className="hidden min-[700px]:flex" label={machineName} logo={machine?.provider} />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent className="ds-modal max-h-[50svh] min-w-52 overflow-y-auto font-ui" align="start" side="top">
                                            {s.machines.map((entry) => (
                                                <DropdownMenuItem key={entry.id} disabled={!entry.online && entry.id !== s.target} onSelect={() => update({ target: entry.id })}>
                                                    <BrandLogo name={entry.provider} size={14} />
                                                    <span className="truncate">{entry.name}</span>
                                                    {!entry.online ? (
                                                        <span className="ml-auto pl-3 text-[12px] text-fg-faint">{trans('Offline')}</span>
                                                    ) : entry.id === s.target ? (
                                                        <Check className="ml-auto size-3.5" />
                                                    ) : null}
                                                </DropdownMenuItem>
                                            ))}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                ) : machineName ? (
                                    <PickerButton className="hidden min-[700px]:flex" label={machineName} logo={machine?.provider} menu={false} disabled />
                                ) : null}
                                <span className="flex-1" />
                                <DashButton label={trans('Cancel')} onClick={close} />

                                {/* Your own code */}
                                {s.step === 'pick' && isOwnCode ? (
                                    ssh && !ssh.publicKey ? (
                                        <DashButton
                                            variant="primary"
                                            loading={ssh.busy === 'key'}
                                            disabled={ssh.busy !== null || !ssh.service}
                                            label={ssh.busy === 'key' ? trans('Making the key…') : trans('Make a deploy key')}
                                            onClick={() => void makeKey()}
                                        />
                                    ) : ssh && canInspectSsh ? (
                                        <DashButton
                                            variant="primary"
                                            loading={ssh.busy === 'inspect'}
                                            disabled={ssh.busy !== null}
                                            label={ssh.busy === 'inspect' ? trans('Looking inside…') : trans('Key added, look inside')}
                                            onClick={() => void inspectSsh()}
                                        />
                                    ) : ssh ? (
                                        !ssh.commit ? (
                                            <DashButton
                                                variant="primary"
                                                loading={ssh.busy === 'resolve'}
                                                disabled={ssh.busy !== null}
                                                label={ssh.busy === 'resolve' ? trans('Checking…') : trans('Key added, check')}
                                                onClick={() => void lookUpBranch()}
                                            />
                                        ) : (
                                            <DashButton variant="primary" disabled={!s.sshSetup} label={trans('Continue')} onClick={continueSsh} />
                                        )
                                    ) : (
                                        <DashButton
                                            variant="primary"
                                            loading={busy}
                                            disabled={busy || s.repoInput.trim() === ''}
                                            label={busy ? trans('Looking inside…') : trans('Continue')}
                                            onClick={submitRepo}
                                        />
                                    )
                                ) : s.step === 'pick' ? (
                                    <DashButton
                                        variant="primary"
                                        disabled={!pickedTemplate}
                                        label={
                                            pickedTemplate
                                                ? trans('Set up :name', {
                                                      name: pickedTemplate.name,
                                                  })
                                                : trans('Set up')
                                        }
                                        onClick={() => choose(pickedTemplate)}
                                    />
                                ) : selected ? (
                                    <DashButton
                                        type="submit"
                                        form="deploy-configure"
                                        variant="primary"
                                        loading={s.submitting}
                                        disabled={missingAcceptance || busy || (selected.kind === 'image' && !s.build.image)}
                                        label={
                                            s.submitting
                                                ? trans('Queuing…')
                                                : trans('Deploy :name', {
                                                      name: isAppLike && form.service ? form.service : selected.name,
                                                  })
                                        }
                                    />
                                ) : null}
                            </>
                        ) : s.step === 'follow' && result ? (
                            <>
                                <span className="flex-1" />
                                <DashButton label={trans('Close')} onClick={close} />
                                {result.appUrl ? (
                                    <DashButton
                                        variant={followState === 'running' ? 'secondary' : 'primary'}
                                        href={result.appUrl}
                                        label={trans('Open :service', { service: form.service })}
                                        onClick={close}
                                    />
                                ) : null}
                            </>
                        ) : s.step === 'done' ? (
                            <>
                                {machineName ? (
                                    <span className="min-w-0 flex-1 truncate text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">{trans('On :machine', { machine: machineName })}</span>
                                ) : (
                                    <span className="flex-1" />
                                )}
                                {!backCloses ? <DashButton label={trans('Deploy another')} onClick={back} /> : null}
                                <DashButton variant="primary" label={trans('Done')} onClick={close} />
                            </>
                        ) : null}
                    </footer>
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    );
}
