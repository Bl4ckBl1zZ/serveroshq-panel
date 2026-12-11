/** resources/js/components/workflows/AgentSettings.vue */
import { useEffect, useState } from 'react';
import { SelectMenu } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import { EVENTS, FROM_TRIGGER } from './kinds';
import type { Options, WorkflowNode } from './kinds';
import { useEditorState, useWorkflowEditor } from './useWorkflowEditor';

const placeholders = '{{service}} {{machine}} {{trigger}} {{data.field}} {{agent.summary}} {{agent.pr}}';

const field = 'wf-field h-9 w-full px-3 text-[13px]/5';
const label = 'text-[12px]/5 font-[550] text-(--wf-muted)';
const hint = 'text-[12px]/4 text-(--wf-faint)';

type Box = { machine: number; key: string };

function agentBox(options: Options, machineId?: number): Box | null {
    for (const m of options.machines) {
        if (machineId !== undefined && m.id !== machineId) continue;
        const s = m.services.find((s) => s.container && s.managed && /agent/i.test(`${s.name} ${s.key}`)) ?? null;
        if (s) return { machine: m.id, key: s.key };
    }

    return null;
}

export default function AgentSettings({ node, options, twoFactor }: { node: WorkflowNode; options: Options; twoFactor: boolean }) {
    const editor = useWorkflowEditor();
    const readOnly = useEditorState((s) => s.readOnly);
    const triggerEvent = useEditorState((s) => s.nodes.find((n) => n.kind === 'trigger')?.rules.event ?? 'manual');

    function set(key: string, v: string | number | boolean | null): void {
        editor.setRule(node.id, key, v);
    }

    /** The rule as it is in the store now (several writes in a row read each other's). */
    function current(key: string): string {
        const v = editor.getState().nodes.find((n) => n.id === node.id)?.rules[key];

        return v === null || v === undefined ? '' : String(v);
    }

    function value(key: string): string {
        const v = node.rules[key];

        return v === null || v === undefined ? '' : String(v);
    }

    const event = EVENTS.find((e) => e.id === triggerEvent)?.id ?? 'manual';
    const deployTrigger = event === 'deploy.finished';

    const fromTrigger = value('repo') === FROM_TRIGGER;
    const hasRepo = value('repo').trim() !== '';
    // "Another repository…" with nothing typed yet still shows the field.
    const [pickedOther, setPickedOther] = useState(false);
    const otherRepo = !fromTrigger && (hasRepo || pickedOther);
    const pullRequest = node.rules.pull_request === true;

    useEffect(() => {
        if (editor.getState().readOnly || current('service') !== '') return;
        const id = Number(current('machine_id')) || undefined;
        const box = agentBox(options, id);
        if (!box) return;
        if (id === undefined) set('machine_id', String(box.machine));
        set('service', box.key);
        // On mount only, like Vue's onMounted.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useWatch(value('machine_id'), (id) => {
        if (editor.getState().readOnly || current('service') !== '') return;
        const box = agentBox(options, Number(id));
        if (box) set('service', box.key);
    });

    const noAgentAnywhere = agentBox(options) === null;

    // A daemon too old for fresh containers runs agents in the shared one.
    const sharedMachine = options.machines.find((m) => String(m.id) === value('machine_id'));
    const sharedOn = sharedMachine && sharedMachine.isolates === false ? sharedMachine.name : null;

    const presets = [
        {
            id: 'fix',
            label: deployTrigger ? 'Fix the failed deploy' : 'Fix it',
            pr: true,
            prompt: deployTrigger
                ? "The deploy of {{service}} on {{machine}} failed; its build log is below. Work out why. If the cause is in this repository, fix it with the smallest change that makes the build pass. If it isn't (a server problem, a missing setting), change nothing and explain what a person should do."
                : 'Something went wrong: {{trigger}}. Find the cause in this repository and fix it with the smallest change. If it isn’t in the code, change nothing and explain what a person should do.',
        },
        {
            id: 'investigate',
            label: 'Look into it',
            pr: false,
            prompt: 'Look into this: {{trigger}}. Change nothing. Explain the most likely cause, how sure you are, and what a person should do next.',
        },
        {
            id: 'upkeep',
            label: 'Tidy up',
            pr: true,
            prompt: 'Update dependencies with patch and minor releases only, fix anything that breaks, and keep the change small. Don’t touch major versions.',
        },
        {
            id: 'review',
            label: 'Review the code',
            pr: false,
            prompt: 'Review this repository for bugs and security problems. Change nothing. List the most important findings first, each with the file and line and why it matters.',
        },
    ];

    function applyPreset(preset: { pr: boolean; prompt: string }): void {
        set('prompt', preset.prompt);
        set('pull_request', preset.pr && hasRepo);
        if (!hasRepo && deployTrigger && preset.pr) {
            set('repo', FROM_TRIGGER);
            set('pull_request', true);
        }
    }

    return (
        <>
            {noAgentAnywhere ? (
                <p className="rounded-md border border-(--ds-amber)/40 px-3 py-2 text-[12px]/4 text-(--ds-amber)">
                    {trans('No machine has a coding agent yet. On a machine, choose Deploy, then the Coding agent template, and add your Anthropic or OpenAI key. It shows up here once it’s running.')}{' '}
                    <a href={workspacePath('/machines')} className="underline">
                        {trans('Open Machines')}
                    </a>
                </p>
            ) : null}

            <div className="flex flex-col gap-1.5">
                <span className={label}>{trans('What should it do?')}</span>
                {!readOnly ? (
                    <div className="flex flex-wrap gap-1.5">
                        {presets.map((p) => (
                            <button key={p.id} type="button" className="wf-field h-7 px-2.5 text-[12px]/4" onClick={() => applyPreset(p)}>
                                {trans(p.label)}
                            </button>
                        ))}
                    </div>
                ) : null}
                <textarea
                    className="wf-field min-h-32 w-full px-3 py-2 text-[13px]/5"
                    value={value('prompt')}
                    disabled={readOnly}
                    aria-label={trans('What should it do?')}
                    placeholder={trans('Pick a starting point above, or say it in your own words.')}
                    onChange={(e) => set('prompt', e.target.value)}
                />
                <span className={hint}>
                    {' ' + trans('ServerOS adds what started the run, and a failed deploy’s build log. You can use') + ' '}
                    <code className="font-ui-mono">{placeholders}</code>.
                </span>
            </div>

            <label className="flex flex-col gap-1.5">
                <span className={label}>{trans('Repository')}</span>
                {deployTrigger ? (
                    <SelectMenu
                        className={field}
                        value={fromTrigger ? FROM_TRIGGER : otherRepo ? 'other' : ''}
                        disabled={readOnly}
                        options={[
                            { value: '', label: trans('None') },
                            { value: FROM_TRIGGER, label: trans('The deployed app’s repository') },
                            { value: 'other', label: trans('Another repository…') },
                        ]}
                        onValueChange={(v) => {
                            setPickedOther(v === 'other');
                            if (v !== 'other' || fromTrigger) set('repo', v === FROM_TRIGGER ? FROM_TRIGGER : '');
                        }}
                    />
                ) : null}
                {!deployTrigger || otherRepo ? (
                    <input className={cn(field, 'font-ui-mono text-[12px]!')} value={value('repo').trim()} disabled={readOnly} placeholder="owner/name" spellCheck={false} onChange={(e) => set('repo', e.target.value)} />
                ) : null}
                <span className={hint}>{trans('Cloned fresh for each run, through ServerOS’s GitHub App or the container’s GH_TOKEN. Leave it empty for none.')}</span>
            </label>

            {hasRepo ? (
                <label className="flex items-start gap-2 text-[13px]/5">
                    <input type="checkbox" className="mt-1" checked={pullRequest} disabled={readOnly} onChange={(e) => set('pull_request', e.target.checked)} />
                    <span>
                        {trans('Open a pull request with what it changed')}
                        <span className={cn('block', hint)}>{trans('Pushed to a new branch, never merged. The agent never sees the GitHub token.')}</span>
                    </span>
                </label>
            ) : null}

            <details className="group flex flex-col gap-3">
                <summary className="cursor-pointer text-[12px]/5 font-[550] text-(--wf-muted) select-none">{trans('Advanced')}</summary>
                <div className="mt-3 flex flex-col gap-4">
                    <div className="grid grid-cols-2 gap-2">
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Agent')}</span>
                            <SelectMenu
                                className={field}
                                value={value('agent') || 'claude'}
                                disabled={readOnly}
                                options={[
                                    { value: 'claude', label: 'Claude Code' },
                                    { value: 'codex', label: 'Codex' },
                                ]}
                                onValueChange={(v) => set('agent', v)}
                            />
                        </label>
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Model')}</span>
                            <input
                                className={cn(field, 'font-ui-mono text-[12px]!')}
                                value={value('model')}
                                disabled={readOnly}
                                placeholder={value('agent') === 'codex' ? 'gpt-5-codex' : 'sonnet, opus, haiku'}
                                spellCheck={false}
                                onChange={(e) => set('model', e.target.value)}
                            />
                        </label>
                    </div>
                    <span className={cn('-mt-2', hint)}>
                        {value('agent') === 'codex'
                            ? trans('Uses the workspace’s OpenAI key from Settings › AI and MCP, or the container’s own. Empty model: Codex’s default.')
                            : trans('Uses the workspace’s Anthropic key from Settings › AI and MCP, or the container’s own. Empty model: Claude Code’s default.')}
                    </span>

                    {hasRepo ? (
                        <>
                            <label className="flex flex-col gap-1.5">
                                <span className={label}>{trans('Setup, before it starts')}</span>
                                <input className={cn(field, 'font-ui-mono text-[12px]!')} value={value('setup')} disabled={readOnly} placeholder="npm ci" spellCheck={false} onChange={(e) => set('setup', e.target.value)} />
                            </label>
                            <label className="flex flex-col gap-1.5">
                                <span className={label}>{trans('Check that must pass before a pull request')}</span>
                                <input className={cn(field, 'font-ui-mono text-[12px]!')} value={value('check')} disabled={readOnly} placeholder="npm test" spellCheck={false} onChange={(e) => set('check', e.target.value)} />
                                <span className={hint}>{trans('The agent is asked to make it pass; ServerOS runs it again after, and opens nothing if it fails.')}</span>
                            </label>
                            <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2">
                                <label className="flex flex-col gap-1.5">
                                    <span className={label}>{trans('Branch')}</span>
                                    <input className={cn(field, 'font-ui-mono text-[12px]!')} value={value('branch')} disabled={readOnly} placeholder="main" spellCheck={false} onChange={(e) => set('branch', e.target.value)} />
                                </label>
                                <label className="flex flex-col gap-1.5">
                                    <span className={label}>{trans('Pull request title')}</span>
                                    <input className={field} value={value('pr_title')} disabled={readOnly || !pullRequest} placeholder={trans('Changes from the agent')} onChange={(e) => set('pr_title', e.target.value)} />
                                </label>
                            </div>
                        </>
                    ) : null}

                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Also allow')}</span>
                        <input
                            className={cn(field, 'font-ui-mono text-[12px]!')}
                            value={value('allow_hosts')}
                            disabled={readOnly}
                            placeholder="api.example.com, *.example.com"
                            spellCheck={false}
                            onChange={(e) => set('allow_hosts', e.target.value)}
                        />
                        <span className={hint}>
                            {trans(
                                'Each run gets a fresh container that can reach only its model’s API, GitHub and the common package registries. Add other hosts it needs, separated by commas.',
                            )}
                        </span>
                    </label>

                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Time limit')}</span>
                        <SelectMenu
                            className={field}
                            value={value('minutes') || '20'}
                            disabled={readOnly}
                            options={[5, 10, 20, 30, 45, 60].map((m) => ({ value: String(m), label: trans(':count minutes', { count: String(m) }) }))}
                            onValueChange={(v) => set('minutes', Number(v))}
                        />
                    </label>
                </div>
            </details>

            {sharedOn ? (
                <span className="text-[12px]/4 text-(--ds-amber)">
                    {trans('Update the ServerOS daemon on :machine to give each run a fresh container. Until then, runs share the Coding agent container.', { machine: sharedOn })}
                </span>
            ) : null}

            <span className={cn('text-[12px]/4', twoFactor ? 'text-(--wf-faint)' : 'text-(--ds-amber)')}>
                {twoFactor ? trans('Runs in the container as you, the last person to save, and is stopped when its time is up.') : trans('Turn on two-factor authentication to save a workflow that runs agents.')}
            </span>
        </>
    );
}
