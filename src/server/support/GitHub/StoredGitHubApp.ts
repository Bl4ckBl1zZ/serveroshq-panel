/**
 * App\Support\GitHub\StoredGitHubApp: the saved GitHub App, read once per
 * request or queue job (PHP binds it as a scoped instance), so a change
 * applies to the next one without a restart.
 */
import { forgetScoped, scoped, setScoped } from '@/server/context';
import { GitHubAppSetting } from '@/server/models/GitHubAppSetting';

const KEY = 'github.stored_app';

export const StoredGitHubApp = {
    async get(): Promise<GitHubAppSetting | null> {
        let loaded = scoped<Promise<GitHubAppSetting | null>>(KEY);
        if (loaded === undefined) {
            loaded = GitHubAppSetting.query()
                .latest('id')
                .first()
                .catch(() => null);
            setScoped(KEY, loaded);
        }
        return loaded;
    },

    forget(): void {
        forgetScoped(KEY);
    },
};
