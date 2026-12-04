/**
 * routes/api.php: every `api/v1/<path>` route from ApiRoutes::all() (a closure with
 * `defaults.tool`), all answered by ApiController@route. handlers.ts sends them here.
 * `toolPorted(name)` lets the route registry count a route as ported only when its tool is.
 */
import { route } from '@/server/http/controllers/Api/V1/ApiController';
import type { Handler } from '@/server/http/types';

export const routeKey = 'api.v1.tool';

export const handler: Handler = (req) => route(req);

export async function toolPorted(name: string): Promise<boolean> {
    const { toolRegistry } = await import('@/server/mcp/ToolRegistry');
    return (await toolRegistry().find(name)) !== null;
}
