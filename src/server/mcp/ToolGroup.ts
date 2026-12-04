/** App\Mcp\ToolGroup (app/Mcp/ToolGroup.php): a class listing tool classes. */
import type { ToolClass } from './Tool';

export interface ToolGroup {
    phpClass: string;
    tools(): ToolClass[];
}
