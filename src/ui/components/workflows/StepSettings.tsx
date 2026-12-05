/** resources/js/components/workflows/StepSettings.vue */
import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SelectMenu } from '@/ui/components/ui/select';
import { trans } from '@/ui/lib/i18n';
import { SolarCopy as Copy, SolarRotateCw as RotateCw } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import AgentSettings from './AgentSettings';
import { ALL_MACHINES, CONDITIONS, EVENTS, FROM_TRIGGER, STEPS } from './kinds';
import type { Options, WorkflowNode } from './kinds';
import N8nSettings from './N8nSettings';
import ReleaseSettings from './ReleaseSettings';
import { useEditorState, useWorkflowEditor } from './useWorkflowEditor';

const field = 'wf-field h-9 w-full px-3 text-[13px]/5';
const label = 'text-[12px]/5 font-[550] text-(--wf-muted)';
const mono = cn(field, 'font-ui-mono text-[12px]!');
const faint = 'text-[12px]/4 text-(--wf-faint)';

export default function StepSettings({
    node,
    options,
    webhookUrl,
    twoFactor,
    onRotateWebhook,
}: {
    node: WorkflowNode;
    options: Options;
    webhookUrl: string | null;
    twoFactor: boolean;
    onRotateWebhook?: () => void;
}) {
    const editor = useWorkflowEditor();
    const readOnly = useEditorState((s) => s.readOnly);
    const triggerEventId = useEditorState((s) => s.nodes.find((n) => n.kind === 'trigger')?.rules.event ?? 'manual');
    const hasN8n = useEditorState((s) => s.nodes.some((n) => n.kind === 'n8n'));

    const rules = node.rules;

    function set(key: string, v: string | number | boolean | null): void {
        editor.setRule(node.id, key, v);
    }

    function value(key: string): string {
        const v = rules[key];

        return v === null || v === undefined ? '' : String(v);
    }

    const triggerEvent = EVENTS.find((e) => e.id === triggerEventId) ?? EVENTS[0];
    const event = EVENTS.find((e) => e.id === value('event')) ?? EVENTS[0];

    const machine = options.machines.find((m) => String(m.id) === value('machine_id'));

    const services = (() => {
        if (value('machine_id') === FROM_TRIGGER) return [];
        const list = machine?.services ?? [];
        if (node.kind === 'command' || node.kind === 'agent') return list.filter((s) => s.container);

        return list;
    })();

    const projects = options.projects ?? [];
    const project = projects.find((p) => String(p.id) === value('project'));
    const copies = project?.environments.filter((e) => e.source !== null) ?? [];

    function chooseProject(id: string): void {
        set('project', id);
        const chosen = projects.find((p) => String(p.id) === id);
        const copy = chosen?.environments.find((e) => e.source !== null);
        if (node.kind === 'copy_data') {
            set('environment', copy ? String(copy.id) : '');
        } else {
            set('from', copy ? String(copy.id) : '');
            set('to', copy?.source ? String(copy.source) : '');
        }
    }

    const canUseTriggerMachine = triggerEvent.machine === true;
    const canUseTriggerService = node.kind === 'agent' ? false : node.kind === 'redeploy' ? triggerEvent.service === 'deploy' : triggerEvent.service === 'key';

    const [copied, setCopied] = useState<string | null>(null);
    const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(copiedTimer.current), []);
    async function copy(text: string, what: string): Promise<void> {
        try {
            if (!navigator.clipboard) throw new Error('No clipboard');
            await navigator.clipboard.writeText(text);
        } catch {
            toast.error(trans('Couldn’t copy. Select it and copy it yourself.'));

            return;
        }
        setCopied(what);
        clearTimeout(copiedTimer.current);
        copiedTimer.current = setTimeout(() => setCopied(null), 1500);
    }

    const curl = webhookUrl ? `curl -X POST ${webhookUrl} \\\n  -H 'Content-Type: application/json' \\\n  -d '{"ref": "refs/heads/main"}'` : '';

    const githubActions = webhookUrl
        ? [
              '- name: Deploy with ServerOS',
              "  if: github.ref == 'refs/heads/main'",
              '  run: |',
              '    curl -fsS -X POST "$SERVEROS_WEBHOOK" \\',
              "      -H 'Content-Type: application/json' \\",
              '      -d \'{"ref": "${{ github.ref }}", "commit": "${{ github.sha }}"}\'',
              '  env:',
              '    SERVEROS_WEBHOOK: ${{ secrets.SERVEROS_WEBHOOK }}',
          ].join('\n')
        : '';
    const [snippet, setSnippet] = useState<'github' | 'curl'>('github');

    const placeholders = '{{service}} {{machine}} {{trigger}} {{workflow}} {{run_url}} {{data.field}}' + (hasN8n ? ' {{n8n.field}}' : '');

    const fromTriggerOption = { value: FROM_TRIGGER, label: trans('The one from the trigger') };
    const minutesLabel = (m: number) => `${m} ${m === 1 ? trans('minute') : trans('minutes')}`;
    const UrlIcon = copied === 'url' ? Check : Copy;
    const SnippetIcon = copied === 'snippet' ? Check : Copy;

    return (
        <div className="flex flex-col gap-4 text-(--wf-text)">
            {node.kind === 'trigger' ? (
                <>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Starts when')}</span>
                        <SelectMenu className={field} value={value('event') || 'manual'} disabled={readOnly} options={EVENTS.map((e) => ({ value: e.id, label: e.label }))} onValueChange={(v) => set('event', v)} />
                        <span className={faint}>{event.description}</span>
                    </label>

                    {event.id === 'schedule' ? (
                        <>
                            <div className="grid grid-cols-2 gap-3">
                                <label className="flex flex-col gap-1.5">
                                    <span className={label}>{trans('Every')}</span>
                                    <SelectMenu
                                        className={field}
                                        value={value('every')}
                                        disabled={readOnly}
                                        placeholder={trans('Choose…')}
                                        options={[
                                            { value: 'hour', label: trans('Hour') },
                                            { value: 'day', label: trans('Day') },
                                            { value: 'week', label: trans('Week') },
                                        ]}
                                        onValueChange={(v) => set('every', v)}
                                    />
                                </label>
                                <label className="flex flex-col gap-1.5">
                                    <span className={label}>{value('every') === 'hour' ? trans('At minute (UTC)') : trans('At (UTC)')}</span>
                                    <input type="time" className={field} value={value('at') || '03:00'} disabled={readOnly} onChange={(e) => set('at', e.target.value)} />
                                </label>
                            </div>
                            {value('every') === 'week' ? (
                                <label className="flex flex-col gap-1.5">
                                    <span className={label}>{trans('On')}</span>
                                    <SelectMenu
                                        className={field}
                                        value={Number(value('weekday') || '1')}
                                        disabled={readOnly}
                                        options={['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day, i) => ({ value: i + 1, label: day }))}
                                        onValueChange={(v) => set('weekday', v)}
                                    />
                                </label>
                            ) : null}
                        </>
                    ) : null}

                    {event.id === 'git.push' ? (
                        <>
                            <div className="grid grid-cols-[minmax(0,1fr)_8rem] gap-2">
                                <label className="flex flex-col gap-1.5">
                                    <span className={label}>{trans('Repository')}</span>
                                    <input className={mono} value={value('repo')} disabled={readOnly} placeholder="owner/app" spellCheck={false} onChange={(e) => set('repo', e.target.value)} />
                                </label>
                                <label className="flex flex-col gap-1.5">
                                    <span className={label}>{trans('Branch')}</span>
                                    <input className={mono} value={value('branch')} disabled={readOnly} placeholder="main" spellCheck={false} onChange={(e) => set('branch', e.target.value)} />
                                </label>
                            </div>
                            <span className={faint}>
                                {' ' + trans('Pushes reach ServerOS through its GitHub App, so connect it to the repository’s owner under Settings → General. The commit is available as') + ' '}
                                <code className="font-ui-mono">{'{{data.commit}}'}</code>.
                            </span>
                        </>
                    ) : null}

                    {event.id === 'webhook' ? (
                        <div className="flex flex-col gap-2">
                            <span className={label}>{trans('Webhook URL')}</span>
                            {webhookUrl ? (
                                <>
                                    <div className="flex gap-2">
                                        <input className={mono} value={webhookUrl} readOnly onFocus={(e) => e.target.select()} />
                                        <button type="button" className="wf-button shrink-0" aria-label={copied === 'url' ? trans('Copied') : trans('Copy URL')} onClick={() => void copy(webhookUrl, 'url')}>
                                            <UrlIcon className="size-3.5" />
                                        </button>
                                        {!readOnly ? (
                                            <button type="button" className="wf-button shrink-0" title={trans('Make a new URL; the old one stops working')} aria-label={trans('New URL')} onClick={() => onRotateWebhook?.()}>
                                                <RotateCw className="size-3.5" />
                                            </button>
                                        ) : null}
                                    </div>
                                    <span className={faint}>
                                        {' ' + trans('Anyone with this URL can start the workflow, so keep it in your CI’s secrets. JSON you send is available as') + ' '}
                                        <code className="font-ui-mono">{'{{data.field}}'}</code>.
                                    </span>
                                    <div className="flex gap-1 text-[12px]/4">
                                        {(
                                            [
                                                { value: 'github', label: 'GitHub Actions' },
                                                { value: 'curl', label: 'Any CI (curl)' },
                                            ] as const
                                        ).map((option) => (
                                            <button
                                                key={option.value}
                                                type="button"
                                                className={cn('cursor-pointer rounded-md px-2 py-1', snippet === option.value ? 'bg-(--wf-hover) font-medium text-(--wf-text)' : 'text-(--wf-muted) hover:text-(--wf-text)')}
                                                onClick={() => setSnippet(option.value)}
                                            >
                                                {option.label}
                                            </button>
                                        ))}
                                    </div>
                                    <div className="relative">
                                        <pre className="wf-code overflow-x-auto px-3 py-2.5 font-ui-mono text-[11.5px]/5">{snippet === 'github' ? githubActions : curl}</pre>
                                        <button type="button" className="wf-button absolute top-1.5 right-1.5 h-6! px-1.5!" aria-label={trans('Copy')} onClick={() => void copy(snippet === 'github' ? githubActions : curl, 'snippet')}>
                                            <SnippetIcon className="size-3" />
                                        </button>
                                    </div>
                                    {snippet === 'github' ? (
                                        <span className={faint}>
                                            {' ' + trans('Save the URL as a repository secret named') + ' '}
                                            <code className="font-ui-mono">SERVEROS_WEBHOOK</code> {trans('(Settings › Secrets and variables › Actions), then add this as the last step of the job that runs your tests.') + ' '}
                                        </span>
                                    ) : null}
                                </>
                            ) : (
                                <span className={faint}>{trans('Save to get the URL.')}</span>
                            )}
                        </div>
                    ) : null}

                    {event.filters.includes('machine') ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('On machine')}</span>
                            <SelectMenu
                                className={field}
                                value={value('machine_id')}
                                disabled={readOnly}
                                options={[{ value: '', label: trans('Any machine') }, ...options.machines.map((m) => ({ value: String(m.id), label: m.name }))]}
                                onValueChange={(v) => {
                                    set('machine_id', v);
                                    set('service', '');
                                }}
                            />
                        </label>
                    ) : null}
                    {event.filters.includes('service') ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Service')}</span>
                            <SelectMenu
                                className={field}
                                value={value('service')}
                                disabled={readOnly}
                                options={[{ value: '', label: trans('Any service') }, ...(machine?.services ?? []).map((s) => ({ value: s.key, label: s.name }))]}
                                onValueChange={(v) => set('service', v)}
                            />
                        </label>
                    ) : null}
                    {event.filters.includes('deploy') ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Service')}</span>
                            <SelectMenu
                                className={field}
                                value={value('service')}
                                disabled={readOnly}
                                options={[{ value: '', label: trans('Any service') }, ...(machine?.deploys ?? [...new Set(options.machines.flatMap((m) => m.deploys))]).map((d) => ({ value: d, label: d }))]}
                                onValueChange={(v) => set('service', v)}
                            />
                        </label>
                    ) : null}
                    {event.filters.includes('outcome') ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('When it')}</span>
                            <SelectMenu
                                className={field}
                                value={value('outcome') || 'any'}
                                disabled={readOnly}
                                options={[
                                    { value: 'any', label: trans('Succeeds or fails') },
                                    { value: 'succeeded', label: trans('Succeeds') },
                                    { value: 'failed', label: trans('Fails') },
                                ]}
                                onValueChange={(v) => set('outcome', v)}
                            />
                        </label>
                    ) : null}
                    {event.filters.includes('monitor') ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Monitor')}</span>
                            <SelectMenu
                                className={field}
                                value={value('monitor_id')}
                                disabled={readOnly}
                                options={[{ value: '', label: trans('Any monitor') }, ...options.monitors.map((m) => ({ value: String(m.id), label: m.name }))]}
                                onValueChange={(v) => set('monitor_id', v)}
                            />
                        </label>
                    ) : null}
                </>
            ) : null}

            {['redeploy', 'restart', 'start', 'stop', 'command', 'agent', 'backup'].includes(node.kind) ? (
                <>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Machine')}</span>
                        <SelectMenu
                            className={field}
                            value={value('machine_id')}
                            disabled={readOnly}
                            placeholder={trans('Choose a machine…')}
                            options={[
                                ...(canUseTriggerMachine ? [fromTriggerOption] : []),
                                ...(node.kind === 'backup' && options.machines.length ? [{ value: ALL_MACHINES, label: trans('Every machine') }] : []),
                                ...options.machines.map((m) => ({ value: String(m.id), label: m.name })),
                            ]}
                            onValueChange={(v) => {
                                set('machine_id', v);
                                set('service', '');
                            }}
                        />
                        {!options.machines.length ? (
                            <span className={faint}>{trans('Connect a machine first, from Machines.')}</span>
                        ) : value('machine_id') === ALL_MACHINES ? (
                            <span className={faint}>{trans('Machines that are offline when it runs are skipped and noted in the run.')}</span>
                        ) : null}
                    </label>
                    {node.kind !== 'backup' ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{node.kind === 'redeploy' ? trans('App') : node.kind === 'agent' ? trans('Agent’s container') : trans('Service')}</span>
                            <SelectMenu
                                className={field}
                                value={value('service')}
                                disabled={readOnly || !value('machine_id')}
                                placeholder={trans('Choose…')}
                                options={[
                                    ...(canUseTriggerService ? [fromTriggerOption] : []),
                                    ...(node.kind === 'redeploy'
                                        ? (machine?.deploys ?? []).map((d) => ({ value: d, label: d }))
                                        : services.map((s) => ({ value: s.key, label: s.name, hint: s.managed ? undefined : trans('(not managed)'), disabled: !s.managed }))),
                                ]}
                                onValueChange={(v) => set('service', v)}
                            />
                            {node.kind === 'redeploy' && machine && !machine.deploys.length ? (
                                <span className="text-[12px]/4 text-(--ds-amber)">
                                    {' ' + trans('Nothing has been deployed to :name yet. Deploy the app once from its page; then it can be redeployed here.', { name: machine.name }) + ' '}
                                </span>
                            ) : node.kind === 'redeploy' ? (
                                <span className={faint}>{' ' + trans('Runs its last deploy again. Started by a push to the app’s GitHub repository, it deploys the pushed commit.') + ' '}</span>
                            ) : null}
                        </label>
                    ) : null}
                    {node.kind === 'command' ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Command')}</span>
                            <textarea
                                className="wf-field min-h-20 w-full px-3 py-2 font-ui-mono text-[12.5px]/5"
                                value={value('command')}
                                disabled={readOnly}
                                placeholder="php artisan migrate --force"
                                spellCheck={false}
                                onChange={(e) => set('command', e.target.value)}
                            />
                            <span className={cn('text-[12px]/4', twoFactor ? 'text-(--wf-faint)' : 'text-(--ds-amber)')}>
                                {twoFactor ? trans('Runs in the container as you, the last person to save. Up to 5 minutes.') : trans('Turn on two-factor authentication to save a workflow that runs commands.')}
                            </span>
                        </label>
                    ) : null}
                </>
            ) : null}

            {node.kind === 'copy_data' || node.kind === 'promote' ? (
                <>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Project')}</span>
                        <SelectMenu
                            className={field}
                            value={value('project')}
                            disabled={readOnly}
                            placeholder={trans('Choose a project…')}
                            options={projects.map((p) => ({ value: String(p.id), label: p.name }))}
                            onValueChange={(v) => chooseProject(String(v))}
                        />
                        {!projects.length ? <span className={faint}>{trans('Make a project first, from Projects.')}</span> : null}
                    </label>

                    {node.kind === 'copy_data' ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Copy data into')}</span>
                            <SelectMenu
                                className={field}
                                value={value('environment')}
                                disabled={readOnly || !project}
                                placeholder={trans('Choose…')}
                                options={copies.map((e) => ({ value: String(e.id), label: e.name }))}
                                onValueChange={(v) => set('environment', v)}
                            />
                            {project && !copies.length ? (
                                <span className="text-[12px]/4 text-(--ds-amber)">{' ' + trans(':name has no copy yet. Make one with New environment on the project’s page.', { name: project.name }) + ' '}</span>
                            ) : (
                                <span className={faint}>
                                    {' ' + trans('Its PostgreSQL, MySQL, MariaDB and MongoDB databases are filled from the environment it was made from, replacing what’s there. Up to an hour each.') + ' '}
                                </span>
                            )}
                        </label>
                    ) : null}

                    {node.kind === 'promote' ? (
                        <>
                            <label className="flex flex-col gap-1.5">
                                <span className={label}>{trans('Code from')}</span>
                                <SelectMenu
                                    className={field}
                                    value={value('from')}
                                    disabled={readOnly || !project}
                                    placeholder={trans('Choose…')}
                                    options={(project?.environments ?? []).map((e) => ({ value: String(e.id), label: e.name }))}
                                    onValueChange={(v) => set('from', v)}
                                />
                            </label>
                            <label className="flex flex-col gap-1.5">
                                <span className={label}>{trans('Goes to')}</span>
                                <SelectMenu
                                    className={field}
                                    value={value('to')}
                                    disabled={readOnly || !project}
                                    placeholder={trans('Choose…')}
                                    options={(project?.environments ?? []).filter((e) => String(e.id) !== value('from')).map((e) => ({ value: String(e.id), label: e.name }))}
                                    onValueChange={(v) => set('to', v)}
                                />
                                <span className={faint}>
                                    {' ' + trans('Each app there is deployed at the code its copy runs, keeping its own settings, domain and data. Apps already at that code are left alone.') + ' '}
                                </span>
                            </label>
                        </>
                    ) : null}
                </>
            ) : null}

            {node.kind === 'agent' && machine && !services.some((s) => s.managed) ? (
                <span className="-mt-2 text-[12px]/4 text-(--ds-amber)">{trans('Deploy the Coding agent template to :name first, from Deploy, then choose its container here.', { name: machine.name })}</span>
            ) : null}
            {node.kind === 'agent' ? <AgentSettings node={node} options={options} twoFactor={twoFactor} /> : null}

            {node.kind === 'n8n' ? <N8nSettings node={node} options={options} /> : null}

            {node.kind === 'release' ? <ReleaseSettings node={node} options={options} twoFactor={twoFactor} /> : null}

            {node.kind === 'check_monitor' ? (
                <>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Monitor')}</span>
                        <SelectMenu
                            className={field}
                            value={value('monitor_id')}
                            disabled={readOnly}
                            placeholder={trans('Choose a monitor…')}
                            options={options.monitors.map((m) => ({ value: String(m.id), label: m.name }))}
                            onValueChange={(v) => set('monitor_id', v)}
                        />
                        {!options.monitors.length ? <span className={faint}>{trans('Add a monitor on the Monitors page first.')}</span> : null}
                    </label>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Give up after')}</span>
                        <SelectMenu
                            className={field}
                            value={Number(value('timeout') || '5')}
                            disabled={readOnly}
                            options={[1, 2, 5, 10, 15, 30].map((m) => ({ value: m, label: minutesLabel(m) }))}
                            onValueChange={(v) => set('timeout', v)}
                        />
                    </label>
                </>
            ) : null}

            {node.kind === 'http' ? (
                <>
                    <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-2">
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Method')}</span>
                            <SelectMenu
                                className={field}
                                value={value('method') || 'POST'}
                                disabled={readOnly}
                                options={['GET', 'POST', 'PUT'].map((m) => ({ value: m, label: trans(m) }))}
                                onValueChange={(v) => set('method', v)}
                            />
                        </label>
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('URL')}</span>
                            <input className={mono} value={value('url')} disabled={readOnly} placeholder={trans('https://hooks.slack.com/services/…')} spellCheck={false} onChange={(e) => set('url', e.target.value)} />
                        </label>
                    </div>
                    {value('method') !== 'GET' ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Body')}</span>
                            <textarea
                                className="wf-field min-h-20 w-full px-3 py-2 font-ui-mono text-[12px]/5"
                                value={value('body')}
                                disabled={readOnly}
                                placeholder='{"text": "Deployed {{service}}"}'
                                spellCheck={false}
                                onChange={(e) => set('body', e.target.value)}
                            />
                            <span className={faint}>{trans('Empty sends the workflow, run and trigger as JSON. A 2xx answer counts as success.')}</span>
                        </label>
                    ) : null}
                </>
            ) : null}

            {node.kind === 'alert' ? (
                <>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Send to')}</span>
                        <SelectMenu
                            className={field}
                            value={value('to') || 'team'}
                            disabled={readOnly}
                            options={[
                                { value: 'team', label: trans('The team') },
                                { value: 'emails', label: trans('Specific people') },
                                { value: 'both', label: trans('The team and specific people') },
                            ]}
                            onValueChange={(v) => set('to', v)}
                        />
                    </label>
                    {(value('to') || 'team') !== 'team' ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Email addresses')}</span>
                            <input
                                className={field}
                                type="text"
                                inputMode="email"
                                value={value('emails')}
                                disabled={readOnly}
                                placeholder={trans('client@example.com, boss@example.com')}
                                onChange={(e) => set('emails', e.target.value)}
                            />
                            <span className={faint}>{trans('Up to 5, separated by commas. They get a plain email from your workspace’s name with no links into ServerOS; replies go to the workspace owner.')}</span>
                        </label>
                    ) : null}
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Subject')}</span>
                        <input className={field} value={value('subject')} disabled={readOnly} onChange={(e) => set('subject', e.target.value)} />
                    </label>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Message')}</span>
                        <textarea className="wf-field min-h-16 w-full px-3 py-2 text-[13px]/5" value={value('message')} disabled={readOnly} onChange={(e) => set('message', e.target.value)} />
                    </label>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('It’s')}</span>
                        <SelectMenu
                            className={field}
                            value={value('tone') || 'bad'}
                            disabled={readOnly}
                            options={[
                                { value: 'bad', label: trans('A problem') },
                                { value: 'good', label: trans('Good news') },
                            ]}
                            onValueChange={(v) => set('tone', v)}
                        />
                    </label>
                    <span className={faint}>
                        {' ' + trans('The team means owners and admins, as each has chosen under Settings › Profile, plus the workspace’s alert webhook. You can use') + ' '}
                        <code className="font-ui-mono">{placeholders}</code>.
                    </span>
                </>
            ) : null}

            {node.kind === 'wait' ? (
                <label className="flex flex-col gap-1.5">
                    <span className={label}>{trans('Wait for')}</span>
                    <SelectMenu
                        className={field}
                        value={Number(value('minutes') || '2')}
                        disabled={readOnly}
                        options={[1, 2, 5, 10, 15, 30, 60, 120, 360, 720, 1440].map((m) => ({
                            value: m,
                            label: m < 60 ? minutesLabel(m) : trans(m === 60 ? ':count hour' : ':count hours', { count: String(m / 60) }),
                        }))}
                        onValueChange={(v) => set('minutes', v)}
                    />
                </label>
            ) : null}

            {node.kind === 'branch' ? (
                <>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Check')}</span>
                        <SelectMenu className={field} value={value('condition')} disabled={readOnly} options={CONDITIONS.map((c) => ({ value: c.id, label: c.label }))} onValueChange={(v) => set('condition', v)} />
                    </label>
                    {['trigger_field', 'n8n_field'].includes(value('condition')) ? (
                        <div className="grid grid-cols-2 gap-2">
                            <label className="flex flex-col gap-1.5">
                                <span className={label}>{trans('Field')}</span>
                                <input className={mono} value={value('field')} disabled={readOnly} placeholder={trans('ref')} onChange={(e) => set('field', e.target.value)} />
                            </label>
                            <label className="flex flex-col gap-1.5">
                                <span className={label}>{trans('Equals')}</span>
                                <input className={mono} value={value('value')} disabled={readOnly} placeholder={trans('refs/heads/main')} onChange={(e) => set('value', e.target.value)} />
                            </label>
                            {value('condition') === 'n8n_field' ? (
                                <span className={cn('col-span-2', faint)}>{trans('A field of what the last n8n step got back, by dot path, like result.ok.')}</span>
                            ) : (
                                <span className={cn('col-span-2', faint)}>
                                    {' ' + trans('A webhook’s JSON, or the event’s:') + ' '}
                                    <code className="font-ui-mono">outcome</code>, <code className="font-ui-mono">service</code>, <code className="font-ui-mono">machine</code>.
                                </span>
                            )}
                        </div>
                    ) : null}
                    {value('condition') === 'monitor_up' ? (
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Monitor')}</span>
                            <SelectMenu
                                className={field}
                                value={value('monitor_id')}
                                disabled={readOnly}
                                placeholder={trans('Choose…')}
                                options={options.monitors.map((m) => ({ value: String(m.id), label: m.name }))}
                                onValueChange={(v) => set('monitor_id', v)}
                            />
                        </label>
                    ) : null}
                    {['service_running', 'disk_below'].includes(value('condition')) ? (
                        <>
                            <label className="flex flex-col gap-1.5">
                                <span className={label}>{trans('Machine')}</span>
                                <SelectMenu
                                    className={field}
                                    value={value('machine_id')}
                                    disabled={readOnly}
                                    placeholder={trans('Choose…')}
                                    options={[...(canUseTriggerMachine ? [fromTriggerOption] : []), ...options.machines.map((m) => ({ value: String(m.id), label: m.name }))]}
                                    onValueChange={(v) => {
                                        set('machine_id', v);
                                        if (value('service') !== FROM_TRIGGER) set('service', '');
                                    }}
                                />
                            </label>
                            {value('condition') === 'service_running' ? (
                                <label className="flex flex-col gap-1.5">
                                    <span className={label}>{trans('Service')}</span>
                                    <SelectMenu
                                        className={field}
                                        value={value('service')}
                                        disabled={readOnly}
                                        placeholder={trans('Choose…')}
                                        options={[...(triggerEvent.service === 'key' ? [fromTriggerOption] : []), ...(machine?.services ?? []).map((s) => ({ value: s.key, label: s.name }))]}
                                        onValueChange={(v) => set('service', v)}
                                    />
                                </label>
                            ) : (
                                <label className="flex flex-col gap-1.5">
                                    <span className={label}>{trans('Below')}</span>
                                    <SelectMenu
                                        className={field}
                                        value={Number(value('percent') || '85')}
                                        disabled={readOnly}
                                        options={[50, 70, 80, 85, 90, 95].map((p) => ({ value: p, label: trans(':p% full', { p: String(p) }) }))}
                                        onValueChange={(v) => set('percent', v)}
                                    />
                                </label>
                            )}
                        </>
                    ) : null}
                    {value('condition') === 'time_between' ? (
                        <div className="grid grid-cols-2 gap-2">
                            <label className="flex flex-col gap-1.5">
                                <span className={label}>{trans('From (UTC)')}</span>
                                <input type="time" className={field} value={value('from') || '09:00'} disabled={readOnly} onChange={(e) => set('from', e.target.value)} />
                            </label>
                            <label className="flex flex-col gap-1.5">
                                <span className={label}>{trans('To (UTC)')}</span>
                                <input type="time" className={field} value={value('to') || '17:00'} disabled={readOnly} onChange={(e) => set('to', e.target.value)} />
                            </label>
                        </div>
                    ) : null}
                </>
            ) : null}

            {STEPS[node.kind].ports.includes('failed') ? (
                <p className={faint}>
                    {' ' + trans('If it fails, the run goes down') + ' '}
                    <span className="font-medium text-fg-secondary">{trans('failed')}</span>
                    {trans('; with nothing there, the run stops as failed.') + ' '}
                </p>
            ) : null}
        </div>
    );
}
