/** App\Mcp\Tools\Service\ReloadService (reload_service). */
import { ServiceAction } from './ServiceAction';

export class ReloadService extends ServiceAction {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\ReloadService';
    protected readonly toolName = 'reload_service';

    protected action(): string {
        return 'reload';
    }

    protected doing(): string {
        return 'Reloading';
    }
}
