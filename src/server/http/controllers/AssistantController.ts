/**
 * App\Http\Controllers\AssistantController (app/Http/Controllers/AssistantController.php):
 * Ask AI. A message (or an approval) streams back as NDJSON events while the agent works.
 *
 *   __invoke  POST  {workspace}/assistant          workspace.assistant          #[NotAudited]
 *   decide    POST  {workspace}/assistant/decide   workspace.assistant.decide   #[NotAudited]
 *   models    GET   {workspace}/assistant/models   workspace.assistant.models
 */
import { Cache, type Lock } from '@/server/laravel/cache';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AiProviders } from '@/server/support/Ai/AiProviders';
import { AssistantAgent, type Emit } from '@/server/support/Assistant/AssistantAgent';
import { AssistantAllowance } from '@/server/support/Assistant/AssistantAllowance';
import { type ControllerAudit, NotAudited } from '@/server/support/Audit/AuditCoverage';
import { json, StreamedResponse } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    __invoke: NotAudited('A message to Ask AI; the tools it runs are audited themselves'),
    decide: NotAudited('Approving a change in Ask AI; the tool it runs is audited itself'),
};

export const LOCK_SECONDS = 1200;

/** getimagesizefromstring() !== false for the types Ask AI takes: by the file's signature. */
function looksLikeImage(b: Buffer): boolean {
    if (b.length < 12) return false;
    if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true;
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true;
    if (b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a') return true;
    if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return true;
    return false;
}

/** base64_decode($body, true): null when it isn't strict base64. */
function strictBase64(body: string): Buffer | null {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(body)) return null;
    return Buffer.from(body, 'base64');
}

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const data = await req.validate({
        chat: ['nullable', 'string', 'uuid'],
        message: ['required_without:images', 'nullable', 'string', 'max:6000'],
        images: ['nullable', 'array', 'max:' + AssistantAgent.IMAGES_PER_MESSAGE],
        'images.*': ['string', 'max:' + (Math.ceil((AssistantAgent.IMAGE_BYTES * 4) / 3) + 40), 'regex:/^data:image\\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+\\/=]+$/'],
        path: ['nullable', 'string', 'max:300'],
        model: ['nullable', 'string', 'max:100', 'regex:/^(' + Object.keys(AiProviders.PROVIDERS).join('|') + '):[A-Za-z0-9._:\\/\\[\\]-]{1,80}$/'],
    });
    const user = req.user<User>() as User;
    let chat = await AssistantAgent.load((data.chat as string | null | undefined) ?? null, workspace, user);
    const lock = Cache.lock(`assistant:chat:${chat.id}:busy`, LOCK_SECONDS);
    if (!(await lock.get())) {
        return json({ error: 'Ask AI is still working on your last message.' }, 409);
    }
    const why = await AssistantAllowance.take(workspace);
    if (why !== null) {
        await lock.release();

        return json({ error: why, allowance: await AssistantAllowance.for(workspace) }, 429);
    }
    chat = await AssistantAgent.reload(chat);
    const images: { type: string; data: string }[] = [];
    for (const url of (data.images as string[] | null | undefined) ?? []) {
        const comma = url.indexOf(',');
        const head = url.slice(0, comma);
        const body = url.slice(comma + 1);
        const binary = strictBase64(body);
        if (binary === null || binary.length > AssistantAgent.IMAGE_BYTES || !looksLikeImage(binary)) {
            await lock.release();

            return json({ error: 'One of those images couldn’t be read. Try a PNG, JPEG or WebP under 4 MB.' }, 422);
        }
        images.push({ type: head.slice(5, -7), data: body });
    }
    if ((chat.images ?? []).length + images.length > AssistantAgent.IMAGES_PER_CHAT) {
        await lock.release();

        return json({ error: 'This chat has all the images it can take. Start a new chat to send more.' }, 422);
    }

    const agent = new AssistantAgent();

    return stream(lock, workspace, agent, (emit) =>
        agent.ask(chat, workspace, user, String(data.message ?? '').trim(), (data.path as string | null | undefined) ?? null, emit, (data.model as string | null | undefined) ?? null, images),
    );
};

export const models: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');

    return json({
        options: await AiProviders.make().modelOptions(workspace),
        settingsUrl: workspace.url('/settings/mcp'),
    });
};

export const decide: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const data = await req.validate({
        chat: ['required', 'string', 'uuid'],
        call: ['required', 'string', 'max:128'],
        approve: ['required', 'boolean'],
        always: ['sometimes', 'boolean'],
    });
    const user = req.user<User>() as User;
    let chat = await AssistantAgent.load(String(data.chat), workspace, user);
    if (chat.id !== data.chat) {
        return json({ error: 'That chat has expired. Start a new one and ask again.' }, 410);
    }
    const lock = Cache.lock(`assistant:chat:${chat.id}:busy`, LOCK_SECONDS);
    if (!(await lock.get())) {
        return json({ error: 'Ask AI is still working on your last message.' }, 409);
    }
    chat = await AssistantAgent.reload(chat);
    const agent = new AssistantAgent();
    const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on';

    return stream(lock, workspace, agent, (emit) => agent.decide(chat, workspace, user, String(data.call), truthy(data.approve), truthy(data.always ?? false), emit));
};

function stream(lock: Lock, workspace: Workspace, agent: AssistantAgent, work: (emit: Emit) => Promise<void>): StreamedResponse {
    const encoder = new TextEncoder();
    let aborted = false;
    agent.whenAborted(() => aborted);
    const body = new ReadableStream<Uint8Array>({
        async start(controller) {
            const emit: Emit = (event) => {
                if (aborted) return;
                try {
                    controller.enqueue(encoder.encode(JSON.stringify(event).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + '\n'));
                } catch {
                    aborted = true;
                }
            };
            try {
                await work(emit);
                emit({ type: 'done', allowance: await AssistantAllowance.for(workspace) });
            } finally {
                await lock.release();
                if (!aborted) controller.close();
            }
        },
        cancel() {
            aborted = true;
        },
    });

    return new StreamedResponse(body, 200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache',
        'X-Accel-Buffering': 'no',
    });
}
