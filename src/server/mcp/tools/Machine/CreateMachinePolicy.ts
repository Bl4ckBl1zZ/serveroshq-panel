/** App\Mcp\Tools\Machine\CreateMachinePolicy (app/Mcp/Tools/Machine/CreateMachinePolicy.php). */
import { SaveMachinePolicy } from './SaveMachinePolicy';

export class CreateMachinePolicy extends SaveMachinePolicy {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\CreateMachinePolicy';

    protected override creating = true;
}
