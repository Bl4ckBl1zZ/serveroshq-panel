/** App\Mcp\Tools\Service\StartService (start_service). */
import { ServiceAction } from './ServiceAction';

export class StartService extends ServiceAction {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\StartService';
    protected readonly toolName = 'start_service';

    protected action(): string {
        return 'start';
    }

    protected doing(): string {
        return 'Starting';
    }
}
