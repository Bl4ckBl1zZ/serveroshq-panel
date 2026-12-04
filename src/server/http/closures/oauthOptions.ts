/**
 * routes/mcp.php: `Route::options('oauth/{endpoint}', fn () => response('', 204))`.
 * The CORS preflight; McpCors answers it before this runs, as in Laravel.
 */
import { response } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';

export const routeKey = 'OPTIONS oauth/{endpoint}';

export const handler: Handler = () => response('', 204);
