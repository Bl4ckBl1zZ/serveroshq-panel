/**
 * Mirrors tests/Support/FakeLinear.php.
 *
 * A stand-in for Linear's GraphQL API: a workspace with two teams, issues
 * with their comments and state, every operation recorded, and failures on
 * demand.
 *
 *   const linear = FakeLinear.install();
 *   linear.failNext('issueCreate', 500, [], true);   // does the work, then loses the reply
 *   expect(linear.ops()).toEqual(['viewer', 'teams']);
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { Str } from '@/server/laravel/str';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

interface Failure {
    status: number;
    body: Json;
    create?: boolean;
}

function isEmpty(value: unknown): boolean {
    if (Array.isArray(value)) return value.length === 0;
    return value !== null && typeof value === 'object' && Object.keys(value).length === 0;
}

/** PHP `(array) $value`. */
function toArray(value: unknown): Json {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value;
    return [value];
}

/** PHP `(string) $value` for the scalars a request carries. */
function toStr(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}

export class FakeLinear {
    static readonly KEY = 'lin_api_test0123456789abcdefghijklmnopqrstu';

    issues: Record<string, Json> = {};

    calls: { op: string; variables: Json }[] = [];

    private failures: Record<string, Failure[]> = {};

    private number = 0;

    static install(strict = true): FakeLinear {
        const fake = new FakeLinear();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ 'api.linear.app/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    /**
     * Fails the next call of an operation (viewer, teams, team, issueCreate, commentCreate, issueUpdate, issue).
     * With afterDoing it still does the work first, like a reply lost on the way back.
     */
    failNext(op: string, status: number, body: Json = [], afterDoing = false): this {
        (this.failures[op] ??= []).push({ status, body, create: afterDoing });

        return this;
    }

    ops(): string[] {
        return this.calls.map((c) => c.op);
    }

    handle(request: Request): FakeResponse {
        const data = toArray(request.data());
        const query = toStr(data.query ?? '');
        const variables = toArray(data.variables ?? []);
        let op: string;
        if (query.includes('issueCreate')) op = 'issueCreate';
        else if (query.includes('commentCreate')) op = 'commentCreate';
        else if (query.includes('issueUpdate')) op = 'issueUpdate';
        else if (query.includes('issue(id')) op = 'issue';
        else if (query.includes('viewer')) op = 'viewer';
        else if (query.includes('team(id')) op = 'team';
        else if (query.includes('teams(')) op = 'teams';
        else op = 'unknown';
        this.calls.push({ op, variables });

        if ((request.header('Authorization')[0] ?? null) !== FakeLinear.KEY) {
            return Http.response(
                {
                    errors: [
                        {
                            message: 'Authentication required, not authenticated',
                            extensions: { code: 'AUTHENTICATION_ERROR', type: 'authentication error', userPresentableMessage: 'You need to authenticate to access this operation.' },
                        },
                    ],
                },
                400,
            );
        }
        if ((this.failures[op] ?? []).length > 0) {
            const failure = this.failures[op].shift() as Failure;
            if (failure.create ?? false) {
                this.answer(op, variables);
            }

            return Http.response(isEmpty(failure.body) ? { errors: [{ message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] } : failure.body, failure.status);
        }

        return Http.response({ data: this.answer(op, variables) });
    }

    private answer(op: string, v: Json): Json {
        switch (op) {
            case 'viewer':
                return {
                    viewer: { id: 'user-1', name: 'Dana Lee' },
                    organization: { id: 'org-1', name: 'Acme', urlKey: 'acme' },
                    teams: { nodes: [{ id: 'team-1' }, { id: 'team-2' }] },
                };
            case 'teams':
                return {
                    teams: {
                        nodes: [
                            { id: 'team-1', key: 'ENG', name: 'Engineering' },
                            { id: 'team-2', key: 'OPS', name: 'Ops' },
                        ],
                    },
                };
            case 'team':
                return {
                    team:
                        (v.id ?? null) === 'team-1'
                            ? {
                                  id: 'team-1',
                                  key: 'ENG',
                                  name: 'Engineering',
                                  states: {
                                      nodes: [
                                          { id: 'state-todo', name: 'Todo', type: 'unstarted', position: 1 },
                                          { id: 'state-shipped', name: 'Shipped', type: 'completed', position: 4 },
                                          { id: 'state-done', name: 'Done', type: 'completed', position: 3 },
                                          { id: 'state-canceled', name: 'Canceled', type: 'canceled', position: 5 },
                                      ],
                                  },
                                  projects: {
                                      nodes: [
                                          { id: 'proj-1', name: 'Reliability', state: 'started' },
                                          { id: 'proj-old', name: 'Old launch', state: 'completed' },
                                      ],
                                  },
                              }
                            : null,
                    issueLabels: {
                        nodes: [
                            { id: 'label-1', name: 'Incident', team: null },
                            { id: 'label-2', name: 'Bug', team: { id: 'team-1' } },
                            { id: 'label-3', name: 'Ops only', team: { id: 'team-2' } },
                        ],
                    },
                };
            case 'issueCreate':
                return this.create(toArray(v.input ?? []));
            case 'issue':
                return { issue: this.issues[toStr(v.id ?? '')] ?? null };
            case 'commentCreate':
                return this.comment(toArray(v.input ?? []));
            case 'issueUpdate':
                return this.update(toStr(v.id ?? ''), toArray(v.input ?? []));
            default:
                return [];
        }
    }

    private create(input: Json): Json {
        const id = toStr(input.id ?? Str.uuid());
        if (Object.hasOwn(this.issues, id)) {
            return { issueCreate: { success: false, issue: null } };
        }
        this.number++;
        this.issues[id] = {
            id,
            identifier: 'ENG-' + (100 + this.number),
            url: 'https://linear.app/acme/issue/ENG-' + (100 + this.number),
            input,
            stateId: 'state-todo',
            comments: [],
        };
        const issue = this.issues[id];

        return { issueCreate: { success: true, issue: { id: issue.id, identifier: issue.identifier, url: issue.url } } };
    }

    private comment(input: Json): Json {
        const id = toStr(input.issueId ?? '');
        if (Object.hasOwn(this.issues, id)) {
            this.issues[id].comments.push(toStr(input.body ?? ''));
        }

        return { commentCreate: { success: Object.hasOwn(this.issues, id) } };
    }

    private update(id: string, input: Json): Json {
        if (Object.hasOwn(this.issues, id) && input.stateId !== undefined && input.stateId !== null) {
            this.issues[id].stateId = input.stateId;
        }

        return { issueUpdate: { success: Object.hasOwn(this.issues, id) } };
    }
}
