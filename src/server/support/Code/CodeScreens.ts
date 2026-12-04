/**
 * App\Support\Code\CodeScreens (app/Support/Code/CodeScreens.php): page props for the
 * infrastructure-as-code screens, all from the workspace as it runs and from GitHub: the files,
 * what they can't describe, where they go, and the open pull requests that change them. The
 * panel can't apply changes from code, so nothing here offers to.
 */
import { can } from '@/server/auth/gate';
import { route } from '@/server/http/router';
import { GitHubInstallation } from '@/server/models/GitHubInstallation';
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import type { Project } from '@/server/models/Project';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { OAuth } from '@/server/support/Mcp/OAuth';
import { AppSettings } from '@/server/support/Projects/AppSettings';
import { Previews } from '@/server/support/Projects/Previews';
import { ProjectFacts } from '@/server/support/Projects/ProjectFacts';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { CodeGitHub } from './CodeGitHub';
import { CodePlan } from './CodePlan';
import { CodeRepository, type Repository } from './CodeRepository';
import { Diffs } from './Diffs';
import { NeedsLook, type NeedsLookItem } from './NeedsLook';
import { WorkspaceExport, type ExportFile } from './WorkspaceExport';

type Bag = Record<string, unknown>;

export interface CodeExport {
    files: ExportFile[];
    machines: number;
    services: number;
    monitors: number;
    projects: number;
    secrets: number;
    projectPaths: Record<string, string>;
    needsLook: NeedsLookItem[];
    machineModels: Machine[];
    projectModels: Project[];
}

/** sortByDesc(fn => [created_at timestamp, id])->first(). */
function newest(projects: Project[]): Project | null {
    let best: Project | null = null;
    let bestKey: [number, number] | null = null;
    for (const project of projects) {
        const key: [number, number] = [project.created_at?.getTimestamp() ?? 0, project.id];
        if (bestKey === null || key[0] > bestKey[0] || (key[0] === bestKey[0] && key[1] > bestKey[1])) {
            best = project;
            bestKey = key;
        }
    }

    return best;
}

export const CodeScreens = {
    /** The workspace written out as files, with what they can't describe written in as comments. */
    async export(workspace: Workspace): Promise<CodeExport> {
        const built = await WorkspaceExport.build(workspace);
        const items = await NeedsLook.items(built.machineModels, built.machinePaths, built.projectModels, built.projectPaths);

        return {
            files: WorkspaceExport.annotate(built.files, NeedsLook.notes(items)),
            machines: built.machines,
            services: built.services,
            monitors: built.monitors,
            projects: built.projects,
            secrets: built.secrets,
            projectPaths: built.projectPaths,
            needsLook: items,
            machineModels: built.machineModels,
            projectModels: built.projectModels,
        };
    },

    async index(workspace: Workspace, user: User): Promise<Bag> {
        const exported = await CodeScreens.export(workspace);
        const open = newest(exported.projectModels);
        const projectPath: string | undefined = open === null ? undefined : exported.projectPaths[open.uid];
        const firstPath: string | undefined = exported.files.length > 0 ? exported.files[0].path : undefined;
        const openPath = projectPath ?? firstPath ?? null;

        return {
            code: {
                files: exported.files,
                machines: exported.machines,
                services: exported.services,
                monitors: exported.monitors,
                projects: exported.projects,
                secrets: exported.secrets,
                open: openPath,
            },
            github: await github(workspace, user),
            repository: CodeScreens.repositoryProps(CodeRepository.of(workspace)),
            defaults: { branch: CodeRepository.BRANCH, folder: CodeRepository.FOLDER },
            canManage: await can(user, 'manageMachines', workspace),
            needsLook: exported.needsLook.map((item) => ({ title: item.title, body: item.body, icon: item.icon, path: item.path })),
        };
    },

    async setup(workspace: Workspace, uid: string | null): Promise<Bag> {
        const project = await pick(workspace, uid);
        if (project === null) {
            return { project: null, projects: [], source: null, mcpUrl: OAuth.resource(workspace) };
        }

        const monitors = (await workspace.monitors().orderBy('name').get()) as Monitor[];

        return {
            project: { ...projectProps(project), file: await WorkspaceExport.projectFile(workspace, project, monitors) },
            projects: await projectList(workspace),
            mcpUrl: OAuth.resource(workspace),
            source: await source(workspace, project),
        };
    },

    async review(workspace: Workspace, user: User, number: number | null): Promise<Bag> {
        const repository = CodeRepository.of(workspace);
        const githubProps = await github(workspace, user);
        const props: Bag = {
            repository: CodeScreens.repositoryProps(repository),
            github: githubProps,
            pullRequests: [],
            pullRequest: null,
            error: null,
        };
        if (repository === null || !githubProps.connected) return props;

        const reads = CodeGitHub.make();
        const listed = await reads.pullRequests(workspace, repository);
        props.error = listed.error;
        props.pullRequests = listed.pulls.map((pull) => ({ number: pull.number, title: pull.title, author: pull.author, draft: pull.draft, updated: pull.updated }));
        const pull = listed.pulls.find((candidate) => candidate.number === number) ?? listed.pulls[0] ?? null;
        if (pull === null) return props;

        const details = await reads.details(workspace, repository, pull);
        const exported = await CodeScreens.export(workspace);
        const live: Record<string, string[]> = {};
        for (const file of exported.files) live[file.path] = file.lines;
        const proposed: { path: string; content: string | null }[] = [];
        const unreadable: string[] = [];
        for (const file of pull.files) {
            if (file.previous !== null && file.previous !== file.relative) proposed.push({ path: file.previous, content: null });
            if (file.status === 'removed') {
                proposed.push({ path: file.relative, content: null });
                continue;
            }
            const content = details.contents[file.path] ?? null;
            if (content === null) {
                unreadable.push(file.relative);
                continue;
            }
            proposed.push({ path: file.relative, content });
        }
        const plan = CodePlan.make(live, proposed, exported.machineModels);
        const touched = new Map<number, number>();
        for (const change of plan.changes) {
            const id = change.machine?.id;
            if (id) touched.set(id, (touched.get(id) ?? 0) + 1);
        }

        props.pullRequest = {
            number: pull.number,
            title: pull.title,
            url: pull.url,
            author: pull.author,
            draft: pull.draft,
            from: pull.from,
            to: pull.to,
            commit: pull.sha.slice(0, 7),
            commitUrl: `${repository.url}/commit/${pull.sha}`,
            updated: pull.updated,
            files: pull.files.map((file) => ({
                path: file.path,
                status: file.status,
                additions: file.additions,
                deletions: file.deletions,
                lines: file.patch === null ? [] : Diffs.patch(file.patch),
            })),
            reviews: details.reviews,
            checks: details.checks,
            changes: plan.changes,
            unreadable: [...new Set([...unreadable, ...plan.unreadable])],
            machines: exported.machineModels
                .filter((machine) => touched.has(machine.id))
                .map((machine, index) => ({ machine, index }))
                .sort((a, b) => touched.get(b.machine.id)! - touched.get(a.machine.id)! || a.index - b.index)
                .map(({ machine }) => ({ id: machine.id, name: machine.name, provider: machine.provider, changes: touched.get(machine.id)! })),
        };

        return props;
    },

    repositoryProps(repository: Repository | null): Bag | null {
        return repository === null
            ? null
            : {
                  repo: repository.repo,
                  branch: repository.branch,
                  folder: repository.folder,
                  private: repository.private,
                  url: repository.url,
                  pullRequest: repository.pullRequest,
              };
    },
};

async function github(workspace: Workspace, user: User): Promise<{ enabled: boolean; connected: boolean; account: string | null; connectUrl: string | null }> {
    const installation = await GitHubInstallation.query().where('workspace_id', workspace.id).oldest().first();
    const canConnect = await can(user, 'manageMachines', workspace);
    const enabled = await GitHubApp.enabled();

    return {
        enabled,
        connected: installation !== null,
        account: installation?.account_login ?? null,
        connectUrl: !canConnect || installation !== null ? null : enabled ? route('workspace.github.connect', workspace, false) : route('workspace.github.app', workspace, false),
    };
}

/**
 * Where the project's app comes from, as its last deploy recorded it: the GitHub repository, the
 * branch pushes deploy from (or the repository's default branch), the commit and the stack.
 */
async function source(workspace: Workspace, project: Project): Promise<Bag> {
    type Candidate = { app: ReturnType<typeof WorkspaceExport.apps>[number]; deploy: Awaited<ReturnType<typeof AppSettings.lastDeploy>>; job: Bag; repo: string | null };
    let chosen: Candidate | null = null;
    for (const app of WorkspaceExport.apps(project)) {
        const deploy = await AppSettings.lastDeploy(app.getRelation<Machine>('machine'), app.name);
        const raw = (deploy?.command as Bag | null | undefined)?.job;
        const job = raw !== null && typeof raw === 'object' ? (raw as Bag) : {};
        const candidate: Candidate = { app, deploy, job, repo: Previews.repoOf(job) };
        if (candidate.repo !== null) {
            chosen = candidate;
            break;
        }
        chosen ??= candidate;
    }
    if (chosen === null) {
        return { app: null, repo: null, url: null, branch: null, commit: null, upload: false, deployed: false, stack: null };
    }

    const app = chosen.app;
    const repo = chosen.repo;
    let branch: string | null = null;
    if (repo !== null) {
        const push = DeployOnPush.setting(app.getRelation<Machine>('machine'), app.name);
        branch = push.on ? push.branch : null;
        if (branch === null) {
            const listed = (await GitHubApp.make().repositoriesFor(workspace)).find((found) => found.name.toLowerCase() === repo.toLowerCase());
            branch = (listed?.branch ?? '') || null;
        }
    }
    const template = app.template === null || app.template === undefined ? null : ServiceTemplateCatalog.make().find(app.template);
    const commit = chosen.job.commit ?? null;

    return {
        app: app.name,
        repo,
        url: repo === null ? null : `https://github.com/${repo}`,
        branch,
        commit: typeof commit === 'string' && commit !== '' ? commit.slice(0, 7) : null,
        upload: String(chosen.job.repo ?? '').includes('/api/deploy-sources/'),
        deployed: chosen.deploy !== null,
        stack: template !== null ? { slug: template.slug, name: template.name } : new ProjectFacts().kindOf(chosen.deploy),
    };
}

async function pick(workspace: Workspace, uid: string | null): Promise<Project | null> {
    const projects = await WorkspaceExport.projects(workspace);
    const chosen = uid === null ? undefined : projects.find((project) => project.uid === uid);

    return chosen ?? newest(projects);
}

function projectProps(project: Project): Bag {
    return {
        uid: project.uid,
        name: project.name,
        environment: WorkspaceExport.environmentOf(project),
        slug: WorkspaceExport.slug(project.name),
    };
}

async function projectList(workspace: Workspace): Promise<{ uid: string; name: string }[]> {
    return (await WorkspaceExport.projects(workspace)).map((project) => ({ uid: project.uid, name: project.name }));
}
