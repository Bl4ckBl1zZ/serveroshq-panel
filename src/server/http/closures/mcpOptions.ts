/**
 * routes/mcp.php: `Route::options('mcp', fn () => response('', 204)) (the legacy workspace subdomain and the install endpoint on APP_DOMAIN)`.
 * The CORS preflight; McpCors answers it before this runs, as in Laravel.
 */
import { response } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';

export const routeKey = 'OPTIONS mcp';

export const handler: Handler = () => response('', 204);
