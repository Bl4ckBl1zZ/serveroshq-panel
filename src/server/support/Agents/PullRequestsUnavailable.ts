/** App\Support\Agents\PullRequestsUnavailable: agents could run, but not open pull requests where they were asked to; the task can go without them. */
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

export class PullRequestsUnavailable extends RuntimeException {
    static readonly phpClass = 'App\\Support\\Agents\\PullRequestsUnavailable';
}
