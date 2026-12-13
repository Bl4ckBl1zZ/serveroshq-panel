/**
 * resources/js/composables/useAssistant.ts: Ask AI's chat, shared by the
 * panel, the sheet and the pages that start a message. Vue's module-level
 * refs are one external store here (read with useSyncExternalStore); the
 * open/expanded/follow/model choices persist in localStorage, the chat in
 * sessionStorage, as before.
 *
 *   const { open, setOpen, items, send, ... } = useAssistant();
 */
import { useSyncExternalStore } from 'react';
import { PATH_TAB_CHANGE } from '@/ui/composables/usePathTab';
import { onWorkspaceSwitch } from '@/ui/composables/useWorkspaceSwitch';
import { errorMessage, reasonIn, statusMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { currentPage, router } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { assistant } from '@/ui/routes/workspace';
import assistantRoutes from '@/ui/routes/workspace/assistant';

export type StepState = 'running' | 'waiting' | 'done' | 'failed' | 'declined' | 'skipped';

export type AssistantStep = {
    kind: 'step';
    id: string;
    tool: string;
    title: string;
    detail: string;
    state: StepState;
    summary?: string;
    url?: string | null;
    approval?: {
        fields: { label: string; value: string }[];
        destructive: boolean;
        alwaysAsk: boolean;
    };
};

export type AssistantItem = { kind: 'user'; text: string; images?: string[] } | { kind: 'text'; text: string } | { kind: 'error'; text: string } | AssistantStep;

export type ModelOption = {
    provider: string;
    label: string;
    default: string;
    models: { id: string; label: string }[];
};

export type AssistantAllowance = {
    used: number;
    limit: number;
    ownKey: boolean;
    resetsIn: number | null;
};

export type AssistantActivity = 'working' | 'waiting' | 'failed' | null;

type AgentEvent =
    | { type: 'chat'; id: string; model?: string | null }
    | { type: 'text'; text: string }
    | {
          type: 'step';
          id: string;
          tool: string;
          title: string;
          detail: string;
      }
    | { type: 'running'; id: string }
    | {
          type: 'result';
          id: string;
          ok: boolean;
          state: StepState;
          summary: string;
          url?: string | null;
      }
    | {
          type: 'approval';
          id: string;
          tool: string;
          title: string;
          detail: string;
          fields: { label: string; value: string }[];
          destructive: boolean;
          alwaysAsk?: boolean;
          url: string | null;
      }
    | { type: 'navigate'; url: string; target: string }
    | { type: 'error'; message: string }
    | { type: 'ping' }
    | { type: 'done'; allowance: AssistantAllowance };

const OPEN_KEY = 'assistant-open';
const EXPANDED_KEY = 'assistant-expanded';
const FOLLOW_KEY = 'assistant-follow';
const CHAT_KEY = 'assistant-agent-chat';
const MODEL_KEY = 'assistant-model';

function read<T>(storage: () => Storage, key: string, fallback: T): T {
    try {
        const value = storage().getItem(key);
        return value === null ? fallback : (JSON.parse(value) as T);
    } catch {
        return fallback;
    }
}

function write(storage: () => Storage, key: string, value: unknown): void {
    try {
        storage().setItem(key, JSON.stringify(value));
    } catch {}
}

type State = {
    open: boolean;
    expanded: boolean;
    follow: boolean;
    chatId: string | null;
    items: AssistantItem[];
    streaming: boolean;
    allowance: AssistantAllowance | null;
    modelOptions: ModelOption[] | null;
    model: string | null;
    activeModel: string | null;
    /** What's typed in the chat box, so other pages can start a message. */
    composer: string;
};

/** What the server renders (and the first client render hydrates against). */
const SERVER_STATE: State = {
    open: false,
    expanded: false,
    follow: true,
    chatId: null,
    items: [],
    streaming: false,
    allowance: null,
    modelOptions: null,
    model: null,
    activeModel: null,
    composer: '',
};

function initialState(): State {
    if (typeof window === 'undefined') return SERVER_STATE;

    const saved = read<{ id: string | null; items: AssistantItem[] }>(() => sessionStorage, CHAT_KEY, { id: null, items: [] });

    const items = (Array.isArray(saved.items) ? saved.items : []).map((item) =>
        item.kind === 'step' && item.state === 'running'
            ? {
                  ...item,
                  state: 'skipped' as const,
                  summary: 'Interrupted: the page reloaded. Its page shows how it ended.',
              }
            : item,
    );

    return {
        ...SERVER_STATE,
        open: read(() => localStorage, OPEN_KEY, false),
        expanded: read(() => localStorage, EXPANDED_KEY, false),
        follow: read(() => localStorage, FOLLOW_KEY, true),
        chatId: saved.id ?? null,
        items,
        model: read<string | null>(() => localStorage, MODEL_KEY, null),
    };
}

let state: State = initialState();
const listeners = new Set<() => void>();
let controller: AbortController | null = null;
let stoppedByUser = false;
let quickAction = 0;
let pendingQuickLookup: AbortController | null = null;

function cancelQuickAction(): void {
    quickAction++;
    pendingQuickLookup?.abort();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Vue's watchers on the refs: persist what changed, then tell the components. */
function set(patch: Partial<State>): void {
    const before = state;
    state = { ...state, ...patch };

    if (before.open && !state.open) cancelQuickAction();
    if (state.open !== before.open) write(() => localStorage, OPEN_KEY, state.open);
    if (state.expanded !== before.expanded) write(() => localStorage, EXPANDED_KEY, state.expanded);
    if (state.model !== before.model) write(() => localStorage, MODEL_KEY, state.model);
    if (state.follow !== before.follow) write(() => localStorage, FOLLOW_KEY, state.follow);
    if (state.chatId !== before.chatId || state.items !== before.items) {
        write(() => sessionStorage, CHAT_KEY, { id: state.chatId, items: state.items });
    }

    listeners.forEach((l) => l());
}

function push(item: AssistantItem): void {
    set({ items: [...state.items, item] });
}

function updateSteps(update: (step: AssistantStep) => AssistantStep): void {
    set({ items: state.items.map((item) => (item.kind === 'step' ? update(item) : item)) });
}

function updateStep(id: string, update: (step: AssistantStep) => AssistantStep): void {
    updateSteps((item) => (item.id === id ? update(item) : item));
}

function activityOf(s: State): AssistantActivity {
    if (s.items.some((item) => item.kind === 'step' && item.state === 'waiting')) return 'waiting';
    if (s.streaming) return 'working';
    return s.items[s.items.length - 1]?.kind === 'error' ? 'failed' : null;
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

function step(id: string): AssistantStep | undefined {
    return state.items.find((item): item is AssistantStep => item.kind === 'step' && item.id === id);
}

function busyOnPage(): boolean {
    const active = document.activeElement;
    const inChat = (el: Element | null) => !!el?.closest('#assistant-panel, [data-assistant-sheet]');
    if (active instanceof HTMLElement && !inChat(active) && (active.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName))) {
        return true;
    }

    return Array.from(document.querySelectorAll('[role="dialog"][data-state="open"]')).some(
        (dialog) => !inChat(dialog) && !dialog.querySelector('#assistant-panel, [data-assistant-sheet]'),
    );
}

const THEME_TOOLS = ['update_dashboard_theme', 'publish_dashboard_theme'];

function samePage(url: string): string | null {
    try {
        const target = new URL(url, window.location.href);
        if (target.origin !== window.location.origin) return null;
        return target.pathname + target.search;
    } catch {
        return null;
    }
}

function go(url: string): void {
    if (!state.follow) return;
    const path = samePage(url);
    if (!path) return;
    if (busyOnPage()) return;
    const here = window.location.pathname + window.location.search;
    if (path === here) return;
    router.visit(path, { preserveScroll: false });
}

function handle(event: AgentEvent): void {
    switch (event.type) {
        case 'chat':
            set({ chatId: event.id, activeModel: event.model ?? null });
            break;
        case 'text':
            push({ kind: 'text', text: event.text });
            break;
        case 'step':
            push({
                kind: 'step',
                id: event.id,
                tool: event.tool,
                title: event.title,
                detail: event.detail,
                state: 'running',
            });
            break;
        case 'running':
            updateStep(event.id, (s) => ({ ...s, state: 'running' }));
            break;
        case 'result': {
            const s = step(event.id);
            if (s) {
                updateStep(event.id, (item) => ({
                    ...item,
                    state: event.state,
                    summary: event.summary,
                    url: event.url ?? null,
                }));
                if (event.ok && THEME_TOOLS.includes(s.tool)) {
                    // Show the theme Ask AI just changed, without leaving the page.
                    router.reload({
                        only: ['workspaceTheme', 'css', 'hasDraft', 'publishedCss', 'publishedAt'],
                    });
                }
            }
            break;
        }
        case 'approval':
            push({
                kind: 'step',
                id: event.id,
                tool: event.tool,
                title: event.title,
                detail: event.detail,
                state: 'waiting',
                approval: {
                    fields: event.fields,
                    destructive: event.destructive,
                    alwaysAsk: event.alwaysAsk ?? event.destructive,
                },
            });
            if (event.url) go(event.url);
            break;
        case 'navigate':
            go(event.url);
            break;
        case 'error':
            push({ kind: 'error', text: event.message });
            break;
        case 'done':
            set({ allowance: event.allowance });
            break;
    }
}

async function post(url: string, body: Record<string, unknown>, onSending?: () => void, stillCurrent?: () => boolean): Promise<void> {
    set({ streaming: true });
    controller = new AbortController();
    stoppedByUser = false;
    let finished = false;

    try {
        // A quick action can run before the lazy model picker has mounted.
        if ('message' in body && state.model && !state.modelOptions) {
            const { signal } = controller;
            if (stillCurrent) pendingQuickLookup = controller;
            // Stop cancels this message without cancelling the picker's shared request.
            const stopped = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
            await Promise.race([loadModels(), stopped]);
            pendingQuickLookup = null;
            if (signal.aborted) return;
            body.model = chosenModel();
        }
        if (stillCurrent && !stillCurrent()) return;
        onSending?.();
        const response = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            signal: controller.signal,
            headers: {
                Accept: 'application/json, application/x-ndjson',
                'Content-Type': 'application/json',
                'X-CSRF-TOKEN': csrf(),
            },
            body: JSON.stringify(body),
        });

        if (!response.ok || !response.body) {
            const json = await response.json().catch(() => ({}));
            if (json.allowance) set({ allowance: json.allowance });
            if (response.status === 410) {
                set({ chatId: null });
                updateSteps((item) =>
                    item.state === 'running' || item.state === 'waiting' ? { ...item, state: 'skipped', summary: trans('This chat expired') } : item,
                );
            }
            push({
                kind: 'error',
                text: reasonIn(json) ?? (response.status === 429 ? trans('That’s a lot of messages. Give it a minute.') : statusMessage(response.status)),
            });
            return;
        }

        if (!(response.headers.get('Content-Type') ?? '').includes('ndjson')) {
            push({
                kind: 'error',
                text: response.redirected ? trans('You’ve been signed out. Sign in again and ask once more.') : trans('Couldn’t get an answer. Try again.'),
            });
            return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let end: number;
            while ((end = buffer.indexOf('\n')) !== -1) {
                const line = buffer.slice(0, end).trim();
                buffer = buffer.slice(end + 1);
                if (!line) continue;
                try {
                    const event = JSON.parse(line) as AgentEvent;
                    if (event.type === 'done') finished = true;
                    handle(event);
                } catch {}
            }
        }
        if (!finished && !stoppedByUser) {
            push({
                kind: 'error',
                text: trans('The answer stopped partway. Anything already approved may still be running: its page shows how it went.'),
            });
        }
    } catch (cause) {
        if ((cause as Error).name !== 'AbortError') {
            push({
                kind: 'error',
                text: errorMessage(cause, trans('Couldn’t reach Ask AI. Try again.')),
            });
        }
    } finally {
        controller = null;
        const summary = stoppedByUser ? trans('Still finishing on the server; its page shows how it ends') : trans('Stopped');
        set({
            streaming: false,
            items: state.items.map((item) => (item.kind === 'step' && item.state === 'running' ? { ...item, state: 'skipped', summary } : item)),
        });
    }
}

function workspaceSlug(): string {
    return (currentPage().props as { workspace: { slug: string } }).workspace.slug;
}

async function send(text: string, images: string[] = [], onSending?: (composer: string) => void, stillCurrent?: () => boolean): Promise<void> {
    const message = text.trim();
    if ((!message && images.length === 0) || state.streaming) return;
    const body = { chat: state.chatId, message, images, path: window.location.pathname, model: chosenModel() };
    await post(onWorkspace(assistant(workspaceSlug())).url, body, () => {
        // Stop during model lookup leaves both the draft and the server's pending approval intact.
        onSending?.(state.composer);
        updateSteps((item) => (item.state === 'waiting' ? { ...item, state: 'skipped', summary: trans('Skipped') } : item));
        push({ kind: 'user', text: message, images });
    }, stillCurrent);
}

async function decide(item: AssistantStep, approve: boolean, always = false): Promise<void> {
    const currentStep = step(item.id) ?? item;
    if (state.streaming || currentStep.state !== 'waiting' || !state.chatId) return;
    updateStep(item.id, (s) => (approve ? { ...s, state: 'running' } : { ...s, state: 'declined', summary: trans('Declined') }));
    await post(onWorkspace(assistantRoutes.decide(workspaceSlug())).url, {
        chat: state.chatId,
        call: item.id,
        approve,
        always,
    });
}

function chosenModel(): string | null {
    const pick = state.model;
    if (!pick || !state.modelOptions) return null;
    const [provider, ...rest] = pick.split(':');
    const id = rest.join(':');
    const option = state.modelOptions.find((o) => o.provider === provider);

    return option?.models.some((m) => m.id === id) ? pick : null;
}

let modelsLoading: Promise<void> | null = null;

function loadModels(force = false): Promise<void> {
    if (modelsLoading && !force) return modelsLoading;
    const loading: Promise<void> = fetch(onWorkspace(assistantRoutes.models(workspaceSlug())).url, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
    })
        .then((r) => {
            // A failed answer is not kept, so the next call asks again.
            if (!r.ok && modelsLoading === loading) modelsLoading = null;

            return r.ok ? r.json() : { options: [] };
        })
        .then((json: { options?: ModelOption[] }) => {
            set({ modelOptions: json.options ?? [] });
        })
        .catch(() => {
            set({ modelOptions: [] });
            if (modelsLoading === loading) modelsLoading = null;
        });
    modelsLoading = loading;

    return loading;
}

export const loadAssistantPanel = () => import('@/ui/components/workspace/AssistantPanel');

async function askAbout(text: string, onSending?: () => void): Promise<void> {
    set({ open: true });
    if (state.streaming) return;
    const action = ++quickAction;
    const path = window.location.pathname;
    const slug = workspaceSlug();
    const stillCurrent = () => action === quickAction && state.open && window.location.pathname === path && workspaceSlug() === slug;
    const checkPage = () => {
        if (action === quickAction && !stillCurrent()) cancelQuickAction();
    };
    const unlisten = router.on('navigate', checkPage);
    const unwatch = onWorkspaceSwitch(cancelQuickAction);
    window.addEventListener(PATH_TAB_CHANGE, checkPage);
    window.addEventListener('popstate', checkPage);
    try {
        // WorkspaceLayout reports download failures. No request has been sent.
        if (!(await loadAssistantPanel().catch(() => null))) return;
        if (stillCurrent()) await send(text, [], onSending, stillCurrent);
    } finally {
        unwatch();
        unlisten();
        window.removeEventListener(PATH_TAB_CHANGE, checkPage);
        window.removeEventListener('popstate', checkPage);
    }
}

function stop(): void {
    cancelQuickAction();
    stoppedByUser = true;
    controller?.abort();
}

function clear(): void {
    stop();
    set({ chatId: null, items: [] });
}

const setOpen = (value: boolean): void => set({ open: value });
const setExpanded = (value: boolean): void => set({ expanded: value });
const setFollow = (value: boolean): void => set({ follow: value });
const setComposer = (value: string): void => set({ composer: value });
const setModel = (value: string | null): void => set({ model: value });
const toggle = (): void => set({ open: !state.open });

export type UseAssistant = {
    open: boolean;
    setOpen: (value: boolean) => void;
    expanded: boolean;
    setExpanded: (value: boolean) => void;
    follow: boolean;
    setFollow: (value: boolean) => void;
    items: AssistantItem[];
    streaming: boolean;
    activity: AssistantActivity;
    allowance: AssistantAllowance | null;
    send: typeof send;
    askAbout: (text: string, onSending?: () => void) => Promise<void>;
    composer: string;
    setComposer: (value: string) => void;
    model: string | null;
    setModel: (value: string | null) => void;
    modelOptions: ModelOption[] | null;
    activeModel: string | null;
    loadModels: (force?: boolean) => Promise<void>;
    decide: (item: AssistantStep, approve: boolean, always?: boolean) => Promise<void>;
    stop: () => void;
    clear: () => void;
    toggle: () => void;
};

export function useAssistant(): UseAssistant {
    const s = useSyncExternalStore(
        subscribe,
        () => state,
        () => SERVER_STATE,
    );

    return {
        open: s.open,
        setOpen,
        expanded: s.expanded,
        setExpanded,
        follow: s.follow,
        setFollow,
        items: s.items,
        streaming: s.streaming,
        activity: activityOf(s),
        allowance: s.allowance,
        send,
        askAbout,
        composer: s.composer,
        setComposer,
        model: s.model,
        setModel,
        modelOptions: s.modelOptions,
        activeModel: s.activeModel,
        loadModels,
        decide,
        stop,
        clear,
        toggle,
    };
}
