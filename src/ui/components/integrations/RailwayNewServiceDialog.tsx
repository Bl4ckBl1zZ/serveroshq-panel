/**
 * Makes a service at Railway from an account's page: in a project the token sees or a new one,
 * from an image, a GitHub repository or a database template (RailwayCloudController.store).
 * Railway deploys it and it's imported into Services; a database is imported when its service
 * shows up, a minute or so later.
 */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import FilterPills from '@/ui/components/dash/FilterPills';
import IntegrationLogo from '@/ui/components/integrations/IntegrationLogo';
import type { RailwayCreateOptions, RailwayNewServiceBody, RailwaySourceKind } from '@/ui/components/integrations/railway';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu, type SelectMenuGroup, type SelectMenuOption } from '@/ui/components/ui/select';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { store as storeService } from '@/ui/routes/workspace/integrations/railway/services';
import type { Workspace } from '@/ui/types';

type Props = {
    integrationId: number;
    options: RailwayCreateOptions;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

/** The project picker's value for a new project. */
const NEW = '__new__';

const fieldClass =
    'h-8 w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';
const selectClass = 'h-8 rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field';
const labelClass = 'text-[12.5px]/4 text-fg-tertiary';

function FieldNote({ error, note }: { error?: string; note?: string | null }) {
    if (error) {
        return (
            <span className="text-[12px]/4 text-status-down" role="alert">
                {error}
            </span>
        );
    }

    return note ? <span className="text-[12px]/4 text-fg-muted">{note}</span> : null;
}

export default function RailwayNewServiceDialog({ integrationId, options, open = false, onOpenChange }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const slug = page.props.workspace.slug;

    const firstProject = options.projects[0] ?? null;
    const [project, setProject] = useState<string>(firstProject?.id ?? NEW);
    const [environment, setEnvironment] = useState<string | null>(firstProject?.environments[0]?.id ?? null);
    const [newProject, setNewProject] = useState('');
    const [workspaceId, setWorkspaceId] = useState<string | null>(options.workspaces[0]?.id ?? null);
    const [name, setName] = useState('');
    const [source, setSource] = useState<RailwaySourceKind>('image');
    const [image, setImage] = useState('');
    const [repo, setRepo] = useState('');
    const [branch, setBranch] = useState('');
    const [template, setTemplate] = useState<string>(options.templates[0]?.code ?? 'postgres');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [sending, setSending] = useState(false);

    const making = project === NEW;
    const chosen = options.projects.find((candidate) => candidate.id === project) ?? null;
    const environments = chosen?.environments ?? [];
    const severalWorkspaces = options.workspaces.length > 1;
    const templateNames = options.templates.map((candidate) => candidate.name);

    const projectOptions: (SelectMenuOption<string> | SelectMenuGroup<string>)[] = severalWorkspaces
        ? [
              ...options.workspaces
                  .map((workspace) => ({
                      label: workspace.name,
                      options: options.projects.filter((candidate) => candidate.workspaceId === workspace.id).map((candidate) => ({ value: candidate.id, label: candidate.name })),
                  }))
                  .filter((group) => group.options.length > 0),
              { value: NEW, label: trans('New project') },
          ]
        : [...options.projects.map((candidate) => ({ value: candidate.id, label: candidate.name })), { value: NEW, label: trans('New project') }];

    useWatch(open, (shown) => {
        if (!shown) return;
        setErrors({});
        const first = options.projects[0] ?? null;
        setProject(first?.id ?? NEW);
        setEnvironment(first?.environments[0]?.id ?? null);
        setNewProject('');
        setWorkspaceId(options.workspaces[0]?.id ?? null);
        setName('');
        setSource('image');
        setImage('');
        setRepo('');
        setBranch('');
        setTemplate(options.templates[0]?.code ?? 'postgres');
    });

    function pickProject(value: string): void {
        setProject(value);
        const next = options.projects.find((candidate) => candidate.id === value) ?? null;
        setEnvironment(next?.environments[0]?.id ?? null);
    }

    function pickTemplate(code: string): void {
        setTemplate(code);
        const picked = options.templates.find((candidate) => candidate.code === code);
        // Name it after the database unless a name of its own was typed.
        if (picked && (name.trim() === '' || templateNames.includes(name.trim()))) setName(picked.name);
    }

    function pickSource(kind: RailwaySourceKind): void {
        setSource(kind);
        if (kind === 'template') pickTemplate(template);
    }

    function submit(): void {
        if (sending) return;
        setErrors({});
        const body: RailwayNewServiceBody = {
            project_id: making ? null : project,
            environment_id: making ? null : environment,
            new_project: making ? newProject.trim() : null,
            workspace_id: making && severalWorkspaces ? workspaceId : null,
            name: name.trim(),
            source,
            image: source === 'image' ? image.trim() : null,
            repo: source === 'repo' ? repo.trim() : null,
            branch: source === 'repo' && branch.trim() !== '' ? branch.trim() : null,
            template: source === 'template' ? template : null,
        };
        router.post(onWorkspace(storeService({ workspace: slug, integration: integrationId })).url, body, {
            preserveScroll: true,
            only: ['account', 'usage', 'dependents', 'disconnectChoices', 'flash'],
            onStart: () => setSending(true),
            onSuccess: () => onOpenChange?.(false),
            onError: (bag) => setErrors({ ...bag, railway: bag.railway ?? (Object.keys(bag).length ? '' : trans('That didn’t work. Try again.')) }),
            onFinish: () => setSending(false),
        });
    }

    const ready = name.trim() !== '' && (making ? newProject.trim() !== '' : environment !== null) && (source === 'image' ? image.trim() !== '' : source === 'repo' ? repo.trim() !== '' : template !== '');

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent
                className="workspace-panel ds-modal flex max-h-[calc(100svh-2rem)] flex-col gap-0 overflow-hidden !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[520px]"
                showCloseButton={false}
            >
                <div className="flex items-start gap-3 pt-[18px] pr-4 pb-4 pl-5">
                    <IntegrationLogo logo="railway" />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('New Railway service')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">{trans('Railway deploys it, and it’s imported into Services.')}</DialogDescription>
                    </div>
                    <kbd className="flex h-5 items-center rounded-[5px] border-[0.5px] border-edge-strong px-1.5 font-ui text-[11px]/[14px] text-fg-muted">Esc</kbd>
                </div>

                <form
                    className="flex min-h-0 flex-1 flex-col"
                    onSubmit={(e) => {
                        e.preventDefault();
                        submit();
                    }}
                >
                    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-[18px]">
                        <div className={cn('grid grid-cols-1 gap-3', !making && 'sm:grid-cols-2')}>
                            <label className="flex flex-col gap-1.5">
                                <span className={labelClass}>{trans('Project')}</span>
                                <SelectMenu value={project} onValueChange={(value: string) => pickProject(value)} options={projectOptions} aria-label={trans('Project')} className={selectClass} />
                                <FieldNote error={errors.project_id} />
                            </label>
                            {!making ? (
                                <label className="flex flex-col gap-1.5">
                                    <span className={labelClass}>{trans('Environment')}</span>
                                    <SelectMenu
                                        value={environment}
                                        onValueChange={(value: string) => setEnvironment(value)}
                                        options={environments.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
                                        aria-label={trans('Environment')}
                                        className={selectClass}
                                    />
                                    <FieldNote error={errors.environment_id} />
                                </label>
                            ) : null}
                        </div>

                        {making ? (
                            <div className={cn('grid grid-cols-1 gap-3', severalWorkspaces && 'sm:grid-cols-2')}>
                                <label className="flex flex-col gap-1.5">
                                    <span className={labelClass}>{trans('Project name')}</span>
                                    <input
                                        value={newProject}
                                        onChange={(e) => setNewProject(e.target.value)}
                                        type="text"
                                        maxLength={60}
                                        required
                                        autoComplete="off"
                                        spellCheck="false"
                                        placeholder="shop"
                                        className={fieldClass}
                                    />
                                    <FieldNote error={errors.new_project} note={trans('It starts with a production environment.')} />
                                </label>
                                {severalWorkspaces ? (
                                    <label className="flex flex-col gap-1.5">
                                        <span className={labelClass}>{trans('Railway workspace')}</span>
                                        <SelectMenu
                                            value={workspaceId}
                                            onValueChange={(value: string) => setWorkspaceId(value)}
                                            options={options.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))}
                                            aria-label={trans('Railway workspace')}
                                            className={selectClass}
                                        />
                                        <FieldNote error={errors.workspace_id} />
                                    </label>
                                ) : null}
                            </div>
                        ) : null}

                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between gap-3">
                                <span className={labelClass}>{trans('Runs from')}</span>
                                <FilterPills
                                    value={source}
                                    onValueChange={pickSource}
                                    options={[
                                        { value: 'image' as const, label: trans('Image') },
                                        { value: 'repo' as const, label: trans('GitHub repo') },
                                        { value: 'template' as const, label: trans('Database') },
                                    ]}
                                    label={trans('Runs from')}
                                />
                            </div>
                            {source === 'image' ? (
                                <>
                                    <input
                                        value={image}
                                        onChange={(e) => setImage(e.target.value)}
                                        type="text"
                                        maxLength={255}
                                        autoComplete="off"
                                        spellCheck="false"
                                        aria-label={trans('Image')}
                                        placeholder="nginx:1.27"
                                        className={cn(fieldClass, 'font-ui-mono')}
                                    />
                                    <FieldNote error={errors.image} note={trans('Like nginx:1.27 or ghcr.io/owner/app:tag.')} />
                                </>
                            ) : source === 'repo' ? (
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[3fr_2fr]">
                                    <label className="flex flex-col gap-1.5">
                                        <input
                                            value={repo}
                                            onChange={(e) => setRepo(e.target.value)}
                                            type="text"
                                            maxLength={140}
                                            autoComplete="off"
                                            spellCheck="false"
                                            aria-label={trans('GitHub repo')}
                                            placeholder="owner/name"
                                            className={cn(fieldClass, 'font-ui-mono')}
                                        />
                                        <FieldNote error={errors.repo} note={trans('Railway’s GitHub app must see it.')} />
                                    </label>
                                    <label className="flex flex-col gap-1.5">
                                        <input
                                            value={branch}
                                            onChange={(e) => setBranch(e.target.value)}
                                            type="text"
                                            maxLength={255}
                                            autoComplete="off"
                                            spellCheck="false"
                                            aria-label={trans('Branch')}
                                            placeholder={trans('Branch')}
                                            className={cn(fieldClass, 'font-ui-mono')}
                                        />
                                        <FieldNote error={errors.branch} note={trans('Leave it empty and Railway uses the repo’s default branch.')} />
                                    </label>
                                </div>
                            ) : (
                                <>
                                    <div role="radiogroup" aria-label={trans('Database')} className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                                        {options.templates.map((candidate) => (
                                            <button
                                                key={candidate.code}
                                                type="button"
                                                role="radio"
                                                aria-checked={template === candidate.code}
                                                className={cn(
                                                    'flex cursor-pointer items-center justify-center rounded-[8px] border-[0.5px] px-2.5 py-1.5 text-[13px]/5 font-medium focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                                    template === candidate.code ? 'border-[rgba(51,97,255,0.7)] bg-[rgba(51,97,255,0.08)]' : 'border-edge-card bg-surface-card hover:bg-surface-hover',
                                                )}
                                                onClick={() => pickTemplate(candidate.code)}
                                            >
                                                {candidate.name}
                                            </button>
                                        ))}
                                    </div>
                                    <FieldNote error={errors.template} note={trans('Railway’s own template, with a volume. It’s imported when it shows up, in a minute or so.')} />
                                </>
                            )}
                            {errors.source ? <FieldNote error={errors.source} /> : null}
                        </div>

                        <label className="flex flex-col gap-1.5">
                            <span className={labelClass}>{trans('Name')}</span>
                            <input
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                type="text"
                                maxLength={60}
                                required
                                autoComplete="off"
                                spellCheck="false"
                                placeholder="web"
                                className={fieldClass}
                            />
                            <FieldNote error={errors.name} />
                        </label>

                        {errors.railway ? (
                            <p
                                className="rounded-[8px] border-[0.5px] border-[rgba(240,105,90,0.25)] bg-[rgba(240,105,90,0.07)] px-3 py-2 text-[12.5px]/[18px] text-fg-secondary"
                                role="alert"
                            >
                                {errors.railway}
                            </p>
                        ) : null}
                    </div>

                    <div className="flex shrink-0 items-center justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                        <DashButton label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                        <DashButton type="submit" variant="primary" label={trans('Make service')} loading={sending} disabled={!ready} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
