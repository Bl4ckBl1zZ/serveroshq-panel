/**
 * App\Support\Code\CodeRepository: where a workspace's code goes on GitHub, a
 * repository its GitHub App can reach, the branch ServerOS pushes to and the
 * folder the files go in.
 */
import type { Workspace } from '@/server/models/Workspace';

export interface Repository {
    repo: string;
    owner: string;
    name: string;
    branch: string;
    folder: string;
    private: boolean;
    url: string;
    pullRequest: { number: number; url: string } | null;
}

/** PHP's (bool) cast. */
function phpBool(value: unknown): boolean {
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === 'object') return true;
    return !(value === false || value === null || value === undefined || value === 0 || value === '' || value === '0');
}

/** PHP's (string) cast for the scalars a JSON setting holds. */
function phpString(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}

/** trim($s, $chars) for a set of single characters. */
function trimChars(s: string, chars: string): string {
    let start = 0;
    let end = s.length;
    while (start < end && chars.includes(s[start])) start++;
    while (end > start && chars.includes(s[end - 1])) end--;
    return s.slice(start, end);
}

function quote(s: string): string {
    return s.replace(/[.\\+*?[^\]$(){}=!<>|:\-#/]/g, '\\$&');
}

export class CodeRepository {
    static readonly BRANCH = 'serveros/export';

    static readonly FOLDER = 'serveros';

    static readonly REPO_PATTERN = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/;

    static readonly FOLDER_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

    static readonly ROOT_FILES = ['backups.yml', 'monitors.yml', 'policies.yml', 'serveros.yml'];

    static of(workspace: Workspace): Repository | null {
        const setting = (workspace.code_repository ?? {}) as Record<string, unknown>;
        const repo = phpString(setting.repo ?? '');
        const match = CodeRepository.REPO_PATTERN.exec(repo);
        if (match === null) return null;
        const pull = setting.pull ?? null;
        const pullRecord = pull !== null && typeof pull === 'object' ? (pull as Record<string, unknown>) : null;

        return {
            repo,
            owner: match[1],
            name: match[2],
            branch: phpString(setting.branch ?? '') || CodeRepository.BRANCH,
            folder: CodeRepository.folder(phpString(setting.folder ?? '')),
            private: phpBool(setting.private ?? false),
            url: `https://github.com/${repo}`,
            pullRequest:
                pullRecord !== null && Number.isInteger(pullRecord.number) && typeof pullRecord.url === 'string'
                    ? { number: pullRecord.number as number, url: pullRecord.url }
                    : null,
        };
    }

    static folder(folder: string): string {
        return trimChars(folder, '/ \t');
    }

    static path(folder: string, file: string): string {
        return folder === '' ? file : `${folder}/${file}`;
    }

    /** A path in the repository as one of the files ServerOS writes, relative to the folder. */
    static relative(folder: string, path: string): string | null {
        const prefix = folder === '' ? '' : `${folder}/`;
        if (!path.startsWith(prefix)) return null;
        const relative = path.slice(prefix.length);
        return /^(machines|projects)\/[^/]+\.ya?ml$/.test(relative) || CodeRepository.ROOT_FILES.includes(relative) ? relative : null;
    }

    /** The machine and project files on the branch that ServerOS may delete once it no longer writes them. */
    static prune(folder: string): RegExp {
        return new RegExp(`^${quote(folder === '' ? '' : `${folder}/`)}(machines|projects)/[^/]+\\.ya?ml$`);
    }
}
