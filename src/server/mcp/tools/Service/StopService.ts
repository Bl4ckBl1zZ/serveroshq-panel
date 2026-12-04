/** App\Mcp\Tools\Service\StopService (stop_service): asks for the service's name first. */
import { ServiceAction } from './ServiceAction';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class StopService extends ServiceAction {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\StopService';
    protected readonly toolName = 'stop_service';

    protected override rules(): Record<string, unknown> {
        return { ...super.rules(), confirm: ['nullable', 'string', 'max:300'] };
    }

    protected override check(data: Bag, service: Bag): void {
        const names = [service.display, service.name ?? null].filter((v): v is string => typeof v === 'string');
        ServiceWork.confirm(data, [...new Set(names)], 'service', 'Stopping takes it down until someone starts it again.');
    }

    protected action(): string {
        return 'stop';
    }

    protected doing(): string {
        return 'Stopping';
    }
}
