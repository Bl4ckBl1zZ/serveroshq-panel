/**
 * App\Http\Controllers\TelegramWebhookController (app/Http/Controllers/TelegramWebhookController.php):
 * the webhook a workspace's Telegram bot sends its updates to, checked against the secret
 * ServerOS gave Telegram, and read once each.
 *
 *   __invoke  POST  api/telegram/{hook}  telegram.webhook
 */
import { TelegramBot } from '@/server/models/TelegramBot';
import type { ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { hashEquals, isInt } from '@/server/support/Integrations/php';
import { TelegramUpdates } from '@/server/support/Integrations/Telegram/TelegramUpdates';
import { json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {};

export const __invoke: Handler = async (req) => {
    const hook = String(req.routeParameter<string>('hook'));
    const bot = await TelegramBot.query().where('hook', hook).with('workspace').first();
    const secret = req.header('X-Telegram-Bot-Api-Secret-Token');
    if (bot === null || typeof secret !== 'string' || secret === '' || !hashEquals(String(bot.secret), secret)) {
        return json({ error: 'Bad secret.' }, 401);
    }

    let update: Record<string, unknown> = {};
    try {
        const decoded = JSON.parse(req.getContent()) as unknown;
        if (decoded !== null && typeof decoded === 'object' && !Array.isArray(decoded)) update = decoded as Record<string, unknown>;
    } catch {
        update = {};
    }
    const id = update.update_id ?? null;
    if (!isInt(id)) return json({ ignored: true });
    const fresh = await TelegramBot.query()
        .whereKey(bot.id)
        .where((q) => q.whereNull('last_update_id').orWhere('last_update_id', '<', id))
        .update({ last_update_id: id });
    if (fresh === 0) return json({ duplicate: true });

    await TelegramUpdates.make().handle(bot, update);

    return json({ ok: true });
};
