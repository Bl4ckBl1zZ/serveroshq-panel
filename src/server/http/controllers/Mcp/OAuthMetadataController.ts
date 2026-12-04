/**
 * App\Http\Controllers\Mcp\OAuthMetadataController: the discovery documents
 * (RFC 8414 authorization server metadata, RFC 9728 protected resource metadata).
 */
import type { Workspace } from '@/server/models/Workspace';
import { OAuth } from '@/server/support/Mcp/OAuth';
import { json } from '../../responses';
import type { Handler } from '../../types';

export const resource: Handler = (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    return json(OAuth.resourceMetadata(workspace, req.routeIs('mcp.legacy.*'))).header('Cache-Control', 'public, max-age=300');
};

export const server: Handler = () => json(OAuth.serverMetadata()).header('Cache-Control', 'public, max-age=300');
