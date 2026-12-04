/**
 * routes/mcp.php: `Route::options('.well-known/{document}', fn () => response('', 204))`.
 * The CORS preflight; McpCors answers it before this runs, as in Laravel.
 */
import { response } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';

export const routeKey = 'OPTIONS .well-known/{document}';

export const handler: Handler = () => response('', 204);
