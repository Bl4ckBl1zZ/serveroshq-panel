/**
 * Mirrors tests/Support/FakeTeams.php.
 *
 * A stand-in for a Teams workflow webhook: it takes messages with Adaptive
 * Card attachments, answers 202 like Power Automate does, keeps the cards
 * and can fail the next post.
 *
 *   const teams = FakeTeams.install();
 *   teams.failNext(404);
 *   expect(teams.titles()).toEqual(['api is down']);
 */
import { type FakeResponse, Http, parseStr, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** PHP `(array) $value`. */
function toArray(value: unknown): Json {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value;
    return [value];
}

function toStr(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}

export class FakeTeams {
    static readonly URL =
        'https://fake-env.01.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/fakeworkflow/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=fake-teams-signature-for-tests';

    /** What each post's card says. */
    cards: Json[] = [];

    private failures: number[] = [];

    static install(strict = true): FakeTeams {
        const fake = new FakeTeams();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ '*.environment.api.powerplatform.com*': (request: Request) => fake.handle(request) });

        return fake;
    }

    failNext(status: number): this {
        this.failures.push(status);

        return this;
    }

    /** Each card's title. */
    titles(): string[] {
        return this.cards.map((card) => toStr(card?.body?.[0]?.text ?? ''));
    }

    handle(request: Request): FakeResponse {
        const status = this.failures.shift();
        if (status !== undefined) {
            return Http.response({ error: { code: 'WorkflowNotFound', message: 'The workflow could not be found.' } }, status);
        }
        const query = parseStr(parseUri(request.url()).query);
        if ((query.sig ?? null) !== 'fake-teams-signature-for-tests') {
            return Http.response({ error: { code: 'DirectApiAuthorizationRequired' } }, 401);
        }
        const body = toArray(request.data());
        const attachment = body.attachments?.[0] ?? null;
        if ((body.type ?? null) !== 'message' || attachment === null || typeof attachment !== 'object' || (attachment.contentType ?? null) !== 'application/vnd.microsoft.card.adaptive') {
            return Http.response({ error: { code: 'InvalidRequestContent' } }, 400);
        }
        this.cards.push(toArray(attachment.content));

        return Http.response('', 202);
    }
}
