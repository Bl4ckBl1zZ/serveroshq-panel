/**
 * App middleware that need domains not ported yet, marked notPorted (parity
 * counts them); port/stubs/http.md says what each one is missing.
 *
 * Security gates fail closed: where the real check would run, the stub answers
 * 501 instead of letting the request through.
 */
import { notPorted, type Middleware } from '../../types';

/** For middleware still waiting on a domain (none right now). */
export function stub(name: string, missing: string, handle: Middleware = (req, next) => next(req)): Middleware {
    return notPorted(`middleware App\\Http\\Middleware\\${name}: needs ${missing}`, ((req, next, ...p) => handle(req, next, ...p)) as Middleware);
}

// Ported by security-selfhosted: SendToInstaller and EnsureInstalling live in their own modules.
export { sendToInstaller } from './SendToInstaller';
// Ported: ResolveCustomDomain, RecordWorkspaceVisit, SendToCustomDomain and TrackViewAs live in their own modules.
export { resolveCustomDomain } from './ResolveCustomDomain';
export { recordWorkspaceVisit } from './RecordWorkspaceVisit';
export { sendToCustomDomain } from './SendToCustomDomain';

export { ensureInstalling } from './EnsureInstalling';

// Ported by mcp-api: AuthenticateApiKey lives in its own module.
export { authenticateApiKey } from './AuthenticateApiKey';
