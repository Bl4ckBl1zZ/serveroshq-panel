/** tests/Feature/OpenAiDiagnosesTest.php */
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { pestTest } from '@tests/harness';
import { type ClientRequest, Http } from '@/server/httpClient';
import { DiagnoseFix } from '@/server/jobs/DiagnoseFix';
import { AgentFix } from '@/server/models/AgentFix';
import { DaemonJob } from '@/server/models/DaemonJob';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { type Ai, AiProviders } from '@/server/support/Ai/AiProviders';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { FixDiagnoser } from '@/server/support/Fixes/FixDiagnoser';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

let ai: Ai;
let answer: Bag;
let responseBody: Bag;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

beforeEach(() => {
    Http.preventStrayRequests();
    ai = { provider: 'openai', key: 'sk-test', model: 'gpt-6.1-sol', own: true };
    answer = { title: 'The shop stopped', steps: [] };
    responseBody = {
        status: 'completed',
        model: 'gpt-6.1-sol',
        output: [
            { type: 'reasoning', summary: [] },
            { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(answer) }] },
        ],
    };
});

async function expectRuntime(promise: Promise<unknown>, message: string): Promise<void> {
    const error = await promise.then(
        () => null,
        (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(RuntimeException);
    expect((error as Error).message).toContain(message);
}

test('OpenAI diagnoses use Responses JSON mode and read typed message output', async () => {
    Http.fake({ 'api.openai.com/v1/responses': Http.response(responseBody) });

    expect(await AiProviders.make().json(ai, 'Return JSON from the evidence.', 'The shop exited.', 2000)).toEqual([answer, 'gpt-6.1-sol']);

    Http.assertSent((r: ClientRequest) => {
        const d = r.data() as Bag;
        return (
            r.url() === 'https://api.openai.com/v1/responses' &&
            same(r.header('Authorization'), ['Bearer sk-test']) &&
            d.model === 'gpt-6.1-sol' &&
            d.instructions === 'Return JSON from the evidence.' &&
            same(d.input, [{ role: 'user', content: 'The shop exited.' }]) &&
            same(d.text, { format: { type: 'json_object' } }) &&
            d.max_output_tokens === 4000 &&
            d.store === false &&
            d.messages === undefined &&
            d.response_format === undefined
        );
    });
    Http.assertSentCount(1);
});

test('incomplete OpenAI diagnoses cannot propose actions even when their JSON is valid', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'openai', key: 'sk-test', hint: 'test', model: 'gpt-6.1-sol' });
    const machine = await MachineFactory.new()
        .for(workspace)
        .create({ inventory: { services: [{ key: 'docker:shop', name: 'shop', manager: 'docker', status: 'exited', details: { managed: 'true' } }] } });
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'investigating' });
    const response = clone(responseBody);
    response.status = 'incomplete';
    response.incomplete_details = { reason: 'max_output_tokens' };
    response.output[1].content[0].text = JSON.stringify({ title: 'Restart shop', steps: [{ type: 'restart', service: 'docker:shop', why: 'Bring it back.' }] });
    Http.fake({ 'api.openai.com/v1/responses': Http.response(response) });

    await new DiagnoseFix(fix.id).handle(new FixDiagnoser());

    await fix.refresh();
    expect(fix.state).toBe('error');
    expect(fix.error).toBe('The model didn’t finish its answer. Try again.');
    expect(fix.actions).toBeNull();
    expect(await DaemonJob.query().count()).toBe(0);
});

pestTest('OpenAI diagnoses require a completed response', [['failed'], ['in_progress'], [null]], async (status: string | null) => {
    const response = clone(responseBody);
    response.status = status;
    Http.fake({ 'api.openai.com/v1/responses': Http.response(response) });

    await expectRuntime(AiProviders.make().json(ai, 'Return JSON.', 'Evidence'), 'didn’t finish');
});

pestTest('OpenAI diagnoses reject refusals and unfinished messages', [['refusal'], ['incomplete message'], ['missing message status']], async (kind: string) => {
    const response = clone(responseBody);
    if (kind === 'refusal') {
        response.output[1].content.push({ type: 'refusal', refusal: 'Cannot help.' });
    } else if (kind === 'incomplete message') {
        response.output[1].status = 'incomplete';
    } else {
        delete response.output[1].status;
    }
    Http.fake({ 'api.openai.com/v1/responses': Http.response(response) });

    await expectRuntime(AiProviders.make().json(ai, 'Return JSON.', 'Evidence'), kind === 'refusal' ? 'declined to answer' : 'didn’t finish');
});

pestTest(
    'OpenAI diagnoses require a complete JSON object',
    { empty: [''], truncated: ['{"steps": ['], 'extra text': ['Here is JSON: {"steps": []}'], array: ['[{"steps": []}]'] },
    async (text: string) => {
        const response = clone(responseBody);
        response.output[1].content[0].text = text;
        Http.fake({ 'api.openai.com/v1/responses': Http.response(response) });

        await expectRuntime(AiProviders.make().json(ai, 'Return JSON.', 'Evidence'), 'wasn’t in the shape');
    },
);

pestTest(
    'OpenAI diagnosis HTTP failures keep their useful errors',
    [
        [401, 'Your OpenAI key was refused.'],
        [404, 'That model isn’t available to your OpenAI key: gpt-6.1-sol.'],
        [429, 'Your OpenAI key is out of requests for now.'],
        [400, 'Your OpenAI key didn’t answer (400): Unsupported model.'],
    ],
    async (status: number, message: string) => {
        Http.fake({ 'api.openai.com/v1/responses': Http.response({ error: { message: 'Unsupported model.' } }, status) });

        await expectRuntime(AiProviders.make().json(ai, 'Return JSON.', 'Evidence'), message);
    },
);

pestTest('diagnoses keep the Anthropic and Groq transports unchanged', [['anthropic'], ['groq']], async (provider: string) => {
    const other: Ai = { ...ai, provider, model: 'existing-model' };
    const body = provider === 'anthropic' ? { content: [{ type: 'text', text: JSON.stringify(answer) }] } : { choices: [{ message: { content: JSON.stringify(answer) } }] };
    const url = provider === 'anthropic' ? 'https://api.anthropic.com/v1/messages' : 'https://api.groq.com/openai/v1/chat/completions';
    Http.fake({ [url]: Http.response(body) });

    expect(await AiProviders.make().json(other, 'Return JSON.', 'Evidence')).toEqual([answer, 'existing-model']);
    Http.assertSent((r: ClientRequest) => {
        const d = r.data() as Bag;
        return r.url() === url && d.messages[0].content === (provider === 'anthropic' ? 'Evidence' : 'Return JSON.') && d.store === undefined && d.text === undefined;
    });
});

test('Anthropic diagnoses send no temperature, which newer Claude models refuse', async () => {
    const other: Ai = { ...ai, provider: 'anthropic', model: 'claude-haiku-5-5' };
    Http.fake({ 'https://api.anthropic.com/v1/messages': Http.response({ content: [{ type: 'text', text: JSON.stringify(answer) }] }) });

    await AiProviders.make().json(other, 'Return JSON.', 'Evidence');

    Http.assertSent((r: ClientRequest) => {
        const d = r.data() as Bag;
        return d.model === 'claude-haiku-5-5' && !('temperature' in d);
    });
});
