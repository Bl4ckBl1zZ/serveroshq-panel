/**
 * App\Support\Fixes\FixDiagnoser (app/Support/Fixes/FixDiagnoser.php): asks the model
 * what's wrong on a machine and which allowed steps would fix it.
 */
import { now } from '@/server/laravel/clock';
import type { AgentFix } from '@/server/models/AgentFix';
import type { Machine } from '@/server/models/Machine';
import { AiFeatures } from '@/server/support/Ai/AiFeatures';
import { AiProviders } from '@/server/support/Ai/AiProviders';
import { elvis, mbSubstr, prettyJson, toStr } from '@/server/support/Ai/php';
import { FixActions } from './FixActions';
import { type Evidence, FixEvidence } from './FixEvidence';

export class FixDiagnoser {
    static readonly phpClass = 'App\\Support\\Fixes\\FixDiagnoser';

    static readonly CONFIDENCE = ['low', 'medium', 'high'];

    constructor(private readonly ai: AiProviders = AiProviders.make()) {}

    async diagnose(fix: AgentFix): Promise<void> {
        const ai = await this.ai.forFeature(fix.workspace_id, AiFeatures.FIXES);
        const machine = (await fix.related<Machine>('machine')) as Machine;
        const evidence = await FixEvidence.gather(machine, fix.service_key);
        await fix.forceFill({ evidence, model: ai.model }).save();

        const [answer, model] = await this.ai.json(ai, FixDiagnoser.instructions(), FixDiagnoser.question(fix, machine, evidence));
        fix.forceFill({ model: mbSubstr(model, 0, 80) });
        const steps = await FixActions.clean(answer.steps ?? [], machine);
        const confidence = FixDiagnoser.CONFIDENCE.includes(answer.confidence as string) ? (answer.confidence as string) : 'low';
        await fix
            .forceFill({
                title: mbSubstr(elvis(toStr(answer.title ?? '').trim(), 'What the agent found') as string, 0, 160),
                cause: elvis(mbSubstr(toStr(answer.cause ?? '').trim(), 0, 600), null),
                explanation: elvis(mbSubstr(toStr(answer.explanation ?? '').trim(), 0, 4000), null),
                confidence,
                actions: steps,
                state: steps.length === 0 ? 'nothing_to_do' : 'needs_approval',
                finished_at: steps.length === 0 ? now() : null,
            })
            .save();
    }

    private static instructions(): string {
        const types = Object.entries(FixActions.TYPES)
            .map(([type, what]) => `- ${type}: ${what}`)
            .join('\n');
        const max = FixActions.MAX_STEPS;

        return `You are ServerOS's server agent. You look at one machine (a VPS the person owns) and work out what is wrong, from the evidence you're given: its state, its services, recent log lines and failed jobs. A person reads your answer and decides whether to approve the steps. You never run anything yourself.

Be careful and honest. Log lines carry their time; mind how old they are compared with now. Base every claim on the evidence and quote the lines that show it. If the evidence doesn't show the cause, say so, keep confidence low and propose nothing rather than guess. Prefer the smallest step that fixes it. Don't propose a step that loses data. A restart that hides a recurring problem should say so.

You may only propose these steps, on services from the evidence whose managed is true (commands only in containers):
${types}
A workflow step runs one of the evidence's workflows: people wrote those and allowed agents to run them. Give its id as "workflow" and no service. Prefer one when it does what's needed.

Answer with one JSON object and nothing else:
{
  "title": "short, plain: what's wrong, under 70 characters",
  "cause": "one or two sentences: the most likely cause",
  "explanation": "plain words for the person deciding, in markdown: what you saw (quote log lines in backticks), why you think it's the cause, what the steps do and what to watch afterwards. Under 180 words.",
  "confidence": "low" | "medium" | "high",
  "steps": [ { "type": "restart", "service": "<exact service key>", "command": "only for type command", "workflow": "only for type workflow: its id", "why": "one sentence" } ]
}
At most ${max} steps. An empty list when nothing should be done, or when it needs a person (a code change, a missing secret, more disk than can be freed safely).
Write like ServerOS: plain, short sentences, no hype, no em dashes.`;
    }

    private static question(fix: AgentFix, machine: Machine, evidence: Evidence): string {
        const about = fix.service_name !== null ? `The problem is about the service ${fix.service_name} (${fix.service_key}) on ${machine.name}.` : `The problem is about the machine ${machine.name}.`;
        const note = toStr(fix.note).trim() !== '' ? '\nWhat the person says: ' + mbSubstr(toStr(fix.note).trim(), 0, 1000) : '';

        return about + note + '\nIt is now ' + now().utc().format('M j H:i') + ' UTC.' + '\n\nEvidence (JSON):\n' + prettyJson(evidence);
    }
}
