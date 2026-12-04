/** resources/js/components/workflows/ReleaseSettings.vue */
import { Plus, X } from 'lucide-react';
import { SelectMenu } from '@/ui/components/ui/select';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { LARAVEL_STEPS } from './kinds';
import type { Options, ReleaseCommand, WorkflowNode } from './kinds';
import { useEditorState, useWorkflowEditor } from './useWorkflowEditor';

const field = 'wf-field h-9 w-full px-3 text-[13px]/5';
const label = 'text-[12px]/5 font-[550] text-(--wf-muted)';
const hint = 'text-[12px]/4 text-(--wf-faint)';
const mono = cn(field, 'font-ui-mono text-[12px]!');

export default function ReleaseSettings({ node, options, twoFactor }: { node: WorkflowNode; options: Options; twoFactor: boolean }) {
    const editor = useWorkflowEditor();
    const readOnly = useEditorState((s) => s.readOnly);
    const pushTrigger = useEditorState((s) => s.nodes.find((n) => n.kind === 'trigger')?.rules.event === 'git.push');

    function set(key: string, v: string | number | boolean | null): void {
        editor.setRule(node.id, key, v);
    }

    function value(key: string): string {
        const v = node.rules[key];

        return v === null || v === undefined ? '' : String(v);
    }

    const machine = options.machines.find((m) => String(m.id) === value('machine_id'));
    const services = (machine?.services ?? []).filter((s) => !s.container);

    const commands: ReleaseCommand[] = (() => {
        try {
            const parsed: unknown = JSON.parse(value('steps') || '[]');

            return Array.isArray(parsed) ? (parsed as ReleaseCommand[]) : [];
        } catch {
            return [];
        }
    })();

    function save(list: ReleaseCommand[]): void {
        set('steps', JSON.stringify(list));
    }

    function update(i: number, change: Partial<ReleaseCommand>): void {
        save(commands.map((c, j) => (j === i ? { ...c, ...change } : c)));
    }

    const atomic = value('mode') === 'atomic';

    function list(key: string): string[] {
        return value(key)
            .split(/[\n,]+/)
            .map((v) => v.trim())
            .filter(Boolean);
    }

    function toggle(key: string, service: string, on: boolean): void {
        const rest = list(key).filter((k) => k !== service);
        set(key, (on ? [...rest, service] : rest).join('\n'));
    }

    return (
        <>
            <label className="flex flex-col gap-1.5">
                <span className={label}>{trans('Machine')}</span>
                <SelectMenu
                    className={field}
                    value={value('machine_id')}
                    disabled={readOnly}
                    placeholder={trans('Choose a machine…')}
                    options={options.machines.map((m) => ({ value: String(m.id), label: m.name }))}
                    onValueChange={(v) => {
                        set('machine_id', v);
                        set('service', '');
                        set('reload', '');
                        set('restart', '');
                    }}
                />
            </label>

            <div className="flex flex-col gap-1.5">
                <span className={label}>{trans('Goes live')}</span>
                <div className="flex gap-1 text-[12.5px]/4">
                    {[
                        { value: 'atomic', label: trans('Build beside, then switch') },
                        { value: 'in_place', label: trans('Update in place') },
                    ].map((option) => (
                        <button
                            key={option.value}
                            type="button"
                            className={cn('cursor-pointer rounded-md px-2 py-1', (value('mode') || 'in_place') === option.value ? 'bg-(--wf-hover) font-medium text-(--wf-text)' : 'text-(--wf-muted) hover:text-(--wf-text)')}
                            disabled={readOnly}
                            onClick={() => set('mode', option.value)}
                        >
                            {option.label}
                        </button>
                    ))}
                </div>
                <span className={hint}>
                    {atomic
                        ? trans('Each release is built in its own folder beside the app, and the app switches to it in one step: no half-updated moment, a failed build changes nothing, and going back is instant.')
                        : trans('The app’s folder is updated where it is, so it runs half-updated while the commands run. A failure puts the last commit back and runs the commands marked On rollback.')}
                </span>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)_8rem] gap-2">
                <label className="flex flex-col gap-1.5">
                    <span className={label}>{trans('Folder')}</span>
                    <input className={mono} value={value('path')} disabled={readOnly} placeholder="/var/www/app" spellCheck={false} onChange={(e) => set('path', e.target.value)} />
                </label>
                <label className="flex flex-col gap-1.5">
                    <span className={label}>{trans('Runs as')}</span>
                    <input className={mono} value={value('user')} disabled={readOnly} placeholder="www-data" spellCheck={false} onChange={(e) => set('user', e.target.value)} />
                </label>
            </div>
            <span className={cn(hint, '-mt-2')}>{trans('A git checkout of the app. Every command runs there as this user, never root.')}</span>

            <label className="flex flex-col gap-1.5">
                <span className={label}>{trans('Runs under')}</span>
                <SelectMenu
                    className={field}
                    value={value('service')}
                    disabled={readOnly || !value('machine_id')}
                    placeholder={trans('Choose…')}
                    options={services.map((s) => ({ value: s.key, label: s.name, hint: s.managed ? undefined : trans('(not managed)'), disabled: !s.managed }))}
                    onValueChange={(v) => set('service', v)}
                />
                <span className={hint}>{trans('The adopted service that serves the app, like PHP-FPM. ServerOS only releases into folders it already looks after.')}</span>
            </label>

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
            <span className={cn(hint, '-mt-2')}>
                {pushTrigger ? trans('Releases the pushed commit when it’s this repository and branch, otherwise the branch’s latest.') : trans('Releases the branch’s latest commit.')}
            </span>

            <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                    <span className={label}>{trans('Commands')}</span>
                    {!readOnly ? (
                        <button type="button" className="text-[12px]/4 text-(--wf-muted) hover:text-(--wf-text)" onClick={() => save(LARAVEL_STEPS)}>
                            {trans('Use Laravel’s')}
                        </button>
                    ) : null}
                </div>
                {commands.length ? (
                    <ul className="flex flex-col divide-y divide-(--wf-line) overflow-hidden rounded-md border border-(--wf-line)">
                        {commands.map((command, i) => (
                            <li key={i} className="flex items-center gap-2 px-2 py-1.5">
                                <span className="w-4 shrink-0 text-right text-[11px] text-(--wf-faint) tabular-nums">{i + 1}</span>
                                <input className="min-w-0 grow bg-transparent font-ui-mono text-[12px]/5 outline-none" value={command.run} disabled={readOnly} spellCheck={false} onChange={(e) => update(i, { run: e.target.value })} />
                                {!atomic ? (
                                    <label className="flex shrink-0 items-center gap-1 text-[11px]/4 text-(--wf-muted)" title={trans('Run it again on the old commit when a release fails and is put back. Leave migrations off.')}>
                                        <input type="checkbox" checked={command.again} disabled={readOnly} onChange={(e) => update(i, { again: e.target.checked })} />
                                        {trans('On rollback')}
                                    </label>
                                ) : null}
                                {!readOnly ? (
                                    <button type="button" className="shrink-0 text-(--wf-faint) hover:text-(--wf-text)" aria-label={trans('Remove')} onClick={() => save(commands.filter((_, j) => j !== i))}>
                                        <X className="size-3.5" />
                                    </button>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                ) : null}
                {!readOnly && commands.length < 12 ? (
                    <button type="button" className="wf-button self-start" onClick={() => save([...commands, { run: '', again: true }])}>
                        <Plus className="size-3.5" />
                        {trans('Add a command')}
                    </button>
                ) : null}
                <span className={hint}>
                    {atomic
                        ? trans('In order, in the new release’s folder, before it goes live. If one fails, the live app is never touched.')
                        : trans('In order, after the checkout. If one fails, ServerOS checks out the last commit again and runs the ones marked On rollback.')}
                </span>
            </div>

            <div className="flex flex-col gap-1.5">
                <span className={label}>{trans('Then')}</span>
                {services.some((s) => s.managed) ? (
                    <ul className="flex flex-col divide-y divide-(--wf-line) overflow-hidden rounded-md border border-(--wf-line)">
                        {services
                            .filter((s) => s.managed)
                            .map((s) => (
                                <li key={s.key} className="flex items-center gap-3 px-2.5 py-1.5 text-[12.5px]/5">
                                    <span className="min-w-0 grow truncate">{s.name}</span>
                                    {(['reload', 'restart'] as const).map((action) => (
                                        <label key={action} className="flex shrink-0 items-center gap-1 text-[11.5px]/4 text-(--wf-muted)">
                                            <input type="checkbox" checked={list(action).includes(s.key)} disabled={readOnly} onChange={(e) => toggle(action, s.key, e.target.checked)} />
                                            {action === 'reload' ? trans('Reload') : trans('Restart')}
                                        </label>
                                    ))}
                                </li>
                            ))}
                    </ul>
                ) : null}
                <span className={hint}>
                    {atomic
                        ? trans('Reload PHP-FPM so it serves the new release, and restart queue workers and the scheduler so they run it too.')
                        : trans('PHP-FPM, so it stops serving the old code from its cache.')}
                </span>
            </div>

            {atomic ? (
                <>
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Shared by every release')}</span>
                        <textarea
                            className="wf-field min-h-14 w-full px-3 py-2 font-ui-mono text-[12px]/5"
                            value={value('shared')}
                            disabled={readOnly}
                            placeholder={'.env\nstorage'}
                            spellCheck={false}
                            onChange={(e) => set('shared', e.target.value)}
                        />
                        <span className={hint}>{trans('One per line, inside the app. The first release moves them out of the app’s folder; every release after links to them.')}</span>
                    </label>
                    <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-2">
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Drop from old releases')}</span>
                            <input className={mono} value={value('trim')} disabled={readOnly} placeholder="node_modules" spellCheck={false} onChange={(e) => set('trim', e.target.value)} />
                        </label>
                        <label className="flex flex-col gap-1.5">
                            <span className={label}>{trans('Keep')}</span>
                            <SelectMenu
                                className={field}
                                value={value('keep') || '3'}
                                disabled={readOnly}
                                options={[2, 3, 5, 10].map((n) => ({ value: String(n), label: trans(':count releases', { count: String(n) }) }))}
                                onValueChange={(v) => set('keep', Number(v))}
                            />
                        </label>
                    </div>
                    <span className={cn(hint, '-mt-2')}>{trans('Kept releases are what you can roll back to in a moment. Dropping node_modules from them saves disk once their assets are built.')}</span>
                </>
            ) : null}

            <label className="flex flex-col gap-1.5">
                <span className={label}>{trans('Health check')}</span>
                <input className={mono} value={value('health_url')} disabled={readOnly} placeholder="https://example.com/up" spellCheck={false} onChange={(e) => set('health_url', e.target.value)} />
                <span className={hint}>{trans('Optional. If it doesn’t answer 2xx after the release, the last commit goes back.')}</span>
            </label>

            {!atomic ? (
                <label className="flex items-start gap-2 text-[12.5px]/5">
                    <input type="checkbox" className="mt-1" checked={node.rules.discard_changes === true} disabled={readOnly} onChange={(e) => set('discard_changes', e.target.checked)} />
                    <span>
                        {trans('Discard edits made on the machine')}
                        <span className={cn('block', hint)}>{trans('Off, a release stops if someone edited a tracked file on the server, so nothing is lost.')}</span>
                    </span>
                </label>
            ) : null}

            {!twoFactor ? <span className="text-[12px]/4 text-(--ds-amber)">{trans('Turn on two-factor authentication to save a workflow that releases apps.')}</span> : null}
        </>
    );
}
