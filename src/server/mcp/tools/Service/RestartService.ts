/** App\Mcp\Tools\Service\RestartService (restart_service). */
import { ServiceAction } from './ServiceAction';

export class RestartService extends ServiceAction {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\RestartService';
    protected readonly toolName = 'restart_service';

    protected action(): string {
        return 'restart';
    }

    protected doing(): string {
        return 'Restarting';
    }
}
