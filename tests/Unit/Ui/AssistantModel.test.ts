import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import type { UseAssistant } from '@/ui/composables/useAssistant';

const visits = vi.hoisted(() => new Set<() => void>());

vi.mock('@/ui/lib/inertia', () => {
    const page = { props: { workspace: { slug: 'acme' } } };
    return {
        currentPage: () => page,
        router: {
            on: (_event: string, listener: () => void) => {
                visits.add(listener);
                return () => visits.delete(listener);
            },
        },
    };
});

afterEach(() => {
    visits.clear();
    vi.unstubAllGlobals();
    vi.doUnmock('@/ui/components/workspace/AssistantPanel');
});

async function openPanel() {
    vi.resetModules();
    const { useAssistant } = await import('@/ui/composables/useAssistant');
    let panel!: UseAssistant;
    function Reader() {
        panel = useAssistant();
        return null;
    }
    renderToStaticMarkup(createElement(Reader));
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { pathname: '/acme/machines' } }));
    vi.stubGlobal('document', { querySelector: () => null });
    return panel;
}

test('a first quick action uses the saved model even while the picker is loading', async () => {
    const panel = await openPanel();
    let resolve!: (response: Response) => void;
    const options = new Promise<Response>((done) => { resolve = done; });
    const requests: string[] = [];
    const messages: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        requests.push(url);
        if (url.endsWith('/models')) return options;
        messages.push(JSON.parse(String(init.body)));
        return new Response('{"type":"done"}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
    });
    panel.setModel('custom:chosen');
    vi.doMock('@/ui/components/workspace/AssistantPanel', () => ({ default: () => null }));
    const sending = panel.askAbout('What is running?');
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    const before = [...requests];
    const duplicate = panel.send('Duplicate');
    resolve(Response.json({ options: [{ provider: 'custom', models: [{ id: 'chosen' }] }] }));
    await Promise.all([sending, duplicate]);

    expect(before).toEqual(['/acme/assistant/models']);
    expect(requests).toEqual(['/acme/assistant/models', '/acme/assistant']);
    expect(messages).toEqual([expect.objectContaining({ model: 'custom:chosen', message: 'What is running?' })]);
});

test('a quick action sends nothing if the panel chunk fails to load', async () => {
    const panel = await openPanel();
    const fetch = vi.fn(async () => new Response('{"type":"done"}\n', { headers: { 'Content-Type': 'application/x-ndjson' } }));
    vi.stubGlobal('fetch', fetch);
    vi.doMock('@/ui/components/workspace/AssistantPanel', () => { throw new Error('test panel chunk unavailable'); });
    const onSending = vi.fn();
    await panel.askAbout('Check machines', onSending);
    expect(fetch).not.toHaveBeenCalled();
    expect(onSending).not.toHaveBeenCalled();
});

test('Stop releases a send while the model picker is still waiting', async () => {
    const panel = await openPanel();
    let release!: () => void;
    const options = new Promise<Response>((resolve) => { release = () => resolve(Response.json({ options: [] })); });
    const fetch = vi.fn(async () => options);
    vi.stubGlobal('fetch', fetch);
    panel.setModel('custom:chosen');
    let done = false;
    const sending = panel.send('Check machines').then(() => { done = true; });
    panel.stop();
    try {
        await vi.waitFor(() => expect(done).toBe(true));
    } finally {
        release();
        await sending;
    }
    expect(fetch).toHaveBeenCalledTimes(1);
});

test('closing a loading panel and choosing another issue only sends the last question', async () => {
    const panel = await openPanel();
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    vi.doMock('@/ui/components/workspace/AssistantPanel', async () => {
        await ready;
        return { default: () => null };
    });
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)).message);
        return new Response('{"type":"done"}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
    });
    const first = panel.askAbout('First issue');
    panel.toggle();
    const second = panel.askAbout('Second issue');
    release();
    await Promise.all([first, second]);
    expect(sent).toEqual(['Second issue']);
});

test('a repeated submit during loading keeps the draft until its one send starts', async () => {
    const panel = await openPanel();
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    vi.doMock('@/ui/components/workspace/AssistantPanel', async () => {
        await ready;
        return { default: () => null };
    });
    let draft = 'Is the machine reporting?';
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)).message);
        return new Response('{"type":"done"}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
    });
    const clearDraft = vi.fn(() => { draft = ''; });
    const submit = () => panel.askAbout(draft || 'Default question', clearDraft);
    const first = submit();
    const repeat = submit();
    expect(draft).toBe('Is the machine reporting?');
    release();
    await Promise.all([first, repeat]);
    expect(sent).toEqual(['Is the machine reporting?']);
    expect(clearDraft).toHaveBeenCalledTimes(1);
    expect(draft).toBe('');
});

test('stopping before submission keeps a saved approval actionable and omits the unsent turn', async () => {
    const approval = { kind: 'step', state: 'waiting', id: 'call-1', title: 'Create tag', detail: 'Synthetic', tool: 'create_tag' } as const;
    const chat = { id: 'chat-1', items: [approval] };
    let saved = JSON.stringify(chat);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { pathname: '/acme/machines' } }));
    vi.stubGlobal('sessionStorage', {
        getItem: () => saved,
        setItem: (_key: string, value: string) => { saved = value; },
    });
    const panel = await openPanel();
    let release!: () => void;
    const models = new Promise<Response>((resolve) => { release = () => resolve(Response.json({ options: [] })); });
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        if (url.endsWith('/models')) return models;
        sent.push(JSON.parse(String(init.body)));
        return new Response('{"type":"done"}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
    });
    panel.setModel('custom:chosen');
    const sending = panel.send('Use another tag');
    const during = JSON.parse(saved);
    panel.stop();
    await sending;
    release();
    expect(during).toEqual(chat);
    expect(JSON.parse(saved)).toEqual(chat);
    await panel.decide(approval, false);
    expect(sent).toEqual([{ chat: 'chat-1', call: 'call-1', approve: false, always: false }]);
});

test.each(['close', 'navigate', 'switch workspace'])('a quick action cancelled by %s while fetching models never starts', async (action) => {
    const panel = await openPanel();
    let release!: () => void;
    const models = new Promise<Response>((resolve) => { release = () => resolve(Response.json({ options: [] })); });
    const fetch = vi.fn(async () => models);
    vi.stubGlobal('fetch', fetch);
    vi.doMock('@/ui/components/workspace/AssistantPanel', () => ({ default: () => null }));
    panel.setModel('custom:chosen');
    const onSending = vi.fn();
    const sending = panel.askAbout('Check machines', onSending);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    if (action === 'close') panel.setOpen(false);
    else if (action === 'switch workspace') {
        Object.assign(window, { setTimeout: vi.fn() });
        Object.assign(window.location, { href: 'https://test.local/acme/machines', origin: 'https://test.local' });
        const { switchTo } = await import('@/ui/composables/useWorkspaceSwitch');
        switchTo({ id: 2, name: 'Beta', slug: 'beta', switchUrl: '/beta', url: '/beta', host: 'test.local', logoUrl: null, pinnedAt: null });
        expect(window.setTimeout).toHaveBeenCalledOnce();
    } else window.location.pathname = '/acme/machines/2';
    release();
    await sending;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onSending).not.toHaveBeenCalled();
});

test.each(['close', 'round trip', 'tab change'])('a cancelled quick question releases the composer before models arrive after %s', async (action) => {
    const panel = await openPanel();
    let release!: () => void;
    const models = new Promise<Response>((resolve) => { release = () => resolve(Response.json({ options: [] })); });
    const questions: string[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith('/models')) return models;
        questions.push(JSON.parse(String(init.body)).message);
        return new Response('{"type":"done"}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
    });
    vi.stubGlobal('fetch', fetch);
    vi.doMock('@/ui/components/workspace/AssistantPanel', () => ({ default: () => null }));
    panel.setModel('custom:chosen');
    let done = false;
    const first = panel.askAbout('First').then(() => { done = true; });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    if (action === 'close') panel.setOpen(false);
    else {
        for (const path of ['/acme/machines/2', '/acme/machines']) {
            window.location.pathname = path;
            if (action === 'tab change') window.dispatchEvent(new Event('serveros:path-tab'));
            else visits.forEach((listen) => listen());
        }
    }
    try {
        await vi.waitFor(() => expect(done).toBe(true));
        const second = panel.askAbout('Second');
        release();
        await second;
    } finally {
        release();
        await first;
    }
    expect(questions).toEqual(['Second']);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(visits.size).toBe(0);
});
