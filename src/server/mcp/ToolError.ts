/** App\Mcp\ToolError (app/Mcp/ToolError.php): a tool's answer to show the AI app as is. */
export class ToolError extends Error {
    static phpClass = 'App\\Mcp\\ToolError';

    constructor(message: string) {
        super(message);
        this.name = 'ToolError';
    }
}
