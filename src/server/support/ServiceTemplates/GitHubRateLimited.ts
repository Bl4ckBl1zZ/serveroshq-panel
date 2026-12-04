/**
 * App\Support\ServiceTemplates\GitHubRateLimited: GitHub turned down a request for the rate
 * limit. The dashboard then has the machine read the repository instead, when its daemon can.
 */
import { ValidationException } from '@/server/laravel/validation';

export class GitHubRateLimited extends ValidationException {
    static override withMessages(messages: Record<string, string | string[]>): GitHubRateLimited {
        const errors: Record<string, string[]> = {};
        for (const [k, v] of Object.entries(messages)) errors[k] = Array.isArray(v) ? v : [v];

        return new GitHubRateLimited(errors);
    }
}
