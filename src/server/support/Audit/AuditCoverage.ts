/**
 * App\Support\Audit\AuditCoverage: every write route in scope must record an
 * Activity (or say why not). Controllers declare it per method or for the
 * whole module, mirroring #[Audited] / #[NotAudited('why')]:
 *
 *   export const audit = { class: Audited, destroy: NotAudited('Only clears a cache.') };
 *
 * AuditContext (ported with the activity domain) marks a request as recorded
 * with `markRecorded(req)`; tools add to `audit.missed_tools`.
 * The test harness throws when missedRecording() returns a message, like tests/TestCase.php.
 */
import { controllerModule, splitAction } from '@/server/http/handlers';
import { route } from '@/server/http/router';
import type { Request } from '@/server/http/Request';
import { RedirectResponse, type HttpResponse } from '@/server/http/responses';
import type { RouteDef } from '@/server/http/types';
import { scoped } from '@/server/context';

export interface AuditedDeclaration {
    kind: 'audited';
}
export interface NotAuditedDeclaration {
    kind: 'notAudited';
    why: string;
}
export type AuditDeclaration = AuditedDeclaration | NotAuditedDeclaration;
/** `export const audit: ControllerAudit = { class?: ..., [method]: ... }` in a controller module. */
export type ControllerAudit = Record<string, AuditDeclaration>;

export const Audited: AuditedDeclaration = { kind: 'audited' };
export function NotAudited(why: string): NotAuditedDeclaration {
    return { kind: 'notAudited', why };
}

/** Request attribute set by AuditContext when something was recorded. */
export const AUDIT_RECORDED = 'audit.recorded';
const MISSED_TOOLS = 'audit.missed_tools';
const ALSO = ['invitations.accept', 'mcp.oauth.approve', 'workspaces.store'];

export function markRecorded(req: Request): void {
    req.attributes.set(AUDIT_RECORDED, true);
}

export function recorded(req: Request): boolean {
    return Boolean(req.attributes.get(AUDIT_RECORDED));
}

export function inScope(def: RouteDef): boolean {
    const action = def.action;
    if (def.methods.every((m) => ['GET', 'HEAD', 'OPTIONS'].includes(m)) || !(action.startsWith('App\\') || action.startsWith('ServerOS\\'))) return false;
    const name = def.name ?? '';
    return name.startsWith('workspace.') || ALSO.includes(name) || def.uri.startsWith('admin/') || def.uri.startsWith('settings/');
}

export async function declaration(def: RouteDef): Promise<AuditDeclaration | null> {
    const { cls, method } = splitAction(def.action);
    const load = controllerModule(cls);
    if (!load) return null;
    const mod = (await load()) as { audit?: ControllerAudit } & Record<string, unknown>;
    if (typeof mod[method] !== 'function') return null;
    return mod.audit?.[method] ?? mod.audit?.class ?? null;
}

export function wroteSilently(req: Request, res: HttpResponse): boolean {
    const status = res.status;
    const succeeded = status < 400 || (status === 409 && res.headers.has('x-inertia-location'));
    return !req.isMethod('GET') && !req.isMethod('HEAD') && succeeded && !(req.hasSession() && req.session().has('errors')) && !recorded(req);
}

function turnedAway(res: HttpResponse): boolean {
    if (!(res instanceof RedirectResponse)) return false;
    const target = res.getTargetUrl().split('?')[0];
    return [route('login'), route('verification.notice'), route('password.confirm')].includes(target);
}

export async function missedRecording(req: Request, res: HttpResponse): Promise<string | null> {
    const def = req.route?.def;
    if (!def || !inScope(def)) return null;
    const decl = await declaration(def);
    if (decl?.kind !== 'audited' || !wroteSilently(req, res) || turnedAway(res)) return null;
    return `${req.method} ${def.uri} (${def.action}) is #[Audited] but recorded nothing. Record it, call AuditContext::nothingChanged() when there was nothing to record, or mark it #[NotAudited('why')].`;
}

export function missedToolRecordings(req: Request): string[] {
    return (req.attributes.get(MISSED_TOOLS) as string[] | undefined) ?? [];
}

export function addMissedTool(req: Request, message: string): void {
    req.attributes.set(MISSED_TOOLS, [...missedToolRecordings(req), message]);
}

// ------------------------------------------------------------ MCP tools (added by mcp-api)

/** The slice of App\Mcp\Tool the tool checks read (kept structural: Tool imports this module). */
interface AuditedTool {
    name(): string;
    scope(): string;
    phpClass(): string;
}

/** AuditCoverage::toolDeclaration(): none for read tools; `static notAudited = 'why'` is #[NotAudited('why')]. */
export function toolDeclaration(tool: AuditedTool): AuditDeclaration | null {
    if (tool.scope() === 'workspace:read') return null;
    const why = (tool.constructor as { notAudited?: string | null }).notAudited;
    return typeof why === 'string' ? NotAudited(why) : Audited;
}

/** AuditCoverage::afterTool(): a write tool that recorded nothing goes on the request's missed list. */
export function afterTool(tool: AuditedTool, req: Request | null = currentRequest()): void {
    if (req === null || toolDeclaration(tool)?.kind !== 'audited' || recorded(req)) return;
    addMissedTool(
        req,
        `The MCP tool ${tool.name()} (${tool.phpClass()}) changed something but recorded nothing. Record it with $context->record(), call AuditContext::nothingChanged() when there was nothing to record, or mark handle() #[NotAudited('why')].`,
    );
}

function currentRequest(): Request | null {
    return scoped<Request>('request') ?? null;
}
