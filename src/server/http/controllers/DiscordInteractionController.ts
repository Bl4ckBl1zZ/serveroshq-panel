/**
 * App\Http\Controllers\DiscordInteractionController (app/Http/Controllers/DiscordInteractionController.php):
 * Discord's interactions endpoint: checked against the app's Ed25519 key before anything
 * is read, then answered (DiscordInteractions).
 *
 *   __invoke  POST  api/discord/interactions  discord.interactions
 */
import type { ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DiscordApp } from '@/server/support/Integrations/Discord/DiscordApp';
import { DiscordInteractions } from '@/server/support/Integrations/Discord/DiscordInteractions';
import { DiscordSignature } from '@/server/support/Integrations/Discord/DiscordSignature';
import { json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {};

export const __invoke: Handler = async (req) => {
    if (!DiscordApp.configured()) return json({ error: 'Discord isn’t set up on this panel.' }, 404);
    const body = req.getContentBytes();
    if (!DiscordSignature.valid(DiscordApp.publicKey(), req.header('X-Signature-Ed25519'), req.header('X-Signature-Timestamp'), body)) {
        return json({ error: 'Invalid request signature.' }, 401);
    }

    let interaction: unknown = null;
    try {
        interaction = JSON.parse(body.toString('utf8'));
    } catch {
        interaction = null;
    }
    if (interaction === null || typeof interaction !== 'object') return json({ error: 'Not JSON.' }, 400);

    const answer = await DiscordInteractions.make().handle(interaction as Record<string, unknown>);

    return answer === null ? json({ error: 'Seen already.' }, 409) : json(answer);
};
