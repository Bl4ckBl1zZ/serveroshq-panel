# Porting guide

How to move one piece of the Laravel app into `next/`. Read `port/ARCHITECTURE.md`
first; this file is the recipe book. Every example is real code from this repo
(left: `app/...`, right: `next/src/...`). Where an example still leans on something
that isn't ported, it says so.

Rules that apply to everything:

- Same names. A PHP class `App\Foo\Bar` lives at `next/src/server/foo/Bar.ts` (or
  where the registry for its kind says), keeps `static phpClass = 'App\\Foo\\Bar'`
  where the type has one, and keeps method and prop names (snake_case columns,
  camelCase methods, as in PHP).
- Same behaviour, checked against PHP. When a value is computed (a hash, a signed
  URL, a date string), make a fixture with the oracle (`port/oracle/run.sh`) and test
  against it. Tests never call docker; fixtures are committed JSON.
- A gap is loud: wrap it in `notPorted('what', fn)` (from `@/server/http/types`) or
  throw `NotPortedError`, and list it in `port/STUBS.md`. Never return a plausible
  fake value.
- Examples 2 (page loader) and 8 (MCP tool) show the code to write, because the
  pieces they need aren't ported yet; the other seven are code that exists and is tested.
- After adding a controller, closure, page, job or command: `npm run gen` (route and
  handler indexes), then `node port/scripts/parity.mjs` to see the counts move.
- Done means `npm run typecheck`, `npm run lint` and `npm test` pass in `next/`.

Contents: [controller](#1-a-controller-action) · [page loader](#2-a-page-loader-inertiarender) ·
[form request](#3-a-form-request) · [model hook](#4-a-model-hook) · [job](#5-a-queued-job) ·
[scheduled command](#6-a-scheduled-command) · [notification](#7-a-notification) ·
[MCP tool](#8-an-mcp-tool) · [Pest test](#9-a-pest-test) · [cheat sheet](#10-cheat-sheet) ·
[UI porting](#11-ui-porting-vue-page-or-component--react)

---

## 1. A controller action

Where: `App\Http\Controllers\<Path>Controller@method` is the export `method` of
`next/src/server/http/controllers/<Path>Controller.ts` (`__invoke` for invokable
controllers; vendor controllers go under `controllers/vendor/<Namespace>/...`).
Closure routes go in `next/src/server/http/closures/<file>.ts` with
`export const routeKey = '<route name>'` (or `'METHOD uri'`) and `export const handler`.
The route itself (URI, middleware, bindings, domain) already exists in
`routes.generated.ts`; you only write the handler. Until the export exists the route
answers 501.

```php
// app/Http/Controllers/LocaleController.php
public function update(Request $request): RedirectResponse
{
    $locale = $request->validate([
        'locale' => ['required', 'string', Rule::in(array_keys(config('app.locales')))],
    ])['locale'];

    $request->user()?->forceFill(['locale' => $locale])->save();

    Cookie::queue(Cookie::forever(SetLocale::COOKIE, $locale, domain: config('session.domain')));

    return back();
}
```

```ts
// next/src/server/http/controllers/LocaleController.ts
export const update: Handler = async (req) => {
    const { locale } = await req.validate({
        locale: ['required', 'string', Rule.in(Object.keys(config<Record<string, string>>('app.locales')))],
    });

    const user = req.user<User>();
    if (user) await user.forceFill({ locale }).save();

    Cookie.queue(Cookie.forever(LOCALE_COOKIE, String(locale), { domain: config<string | null>('session.domain') }));

    return back();
};
```

Notes:

- A handler is `(req, params) => ResponseLike`. Return `back()`, `redirect().route(...)`,
  `json(...)`, `inertia(...)`, `noContent()`, `download(...)`, or throw
  `abort(404)`, `ValidationException.withMessages(...)`, `AuthorizationException`.
  The kernel renders exceptions exactly where Laravel's handler would (422 JSON vs.
  redirect back with errors, 403, 404, 419, 429...).
- Route-model bindings are already resolved by `SubstituteBindings`:
  `req.routeParameter<Workspace>('workspace')` (or `params.workspace`).
- `$request->user()` is `req.user<User>()`; `Auth::user()` is `auth().user()`.
- `Gate::authorize('x', $m)` is `await Gate.authorize('x', m)` (`@/server/auth/gate`);
  `$this->authorize(...)` in a controller is the same call with `Gate.forUser(req.user())`.
- Audit attributes: copy the PHP `#[Audited]` / `#[NotAudited('why')]` attributes into
  `export const audit = { class: Audited, destroy: NotAudited('why') }`
  (`@/server/support/Audit/AuditCoverage`). As in `tests/TestCase.php`, a test fails when
  an in-scope write to an `Audited` action succeeds without recording (the
  `AuditContext` port, which isn't done yet, calls `markRecorded`).

## 2. A page loader (Inertia::render)

A page GET is the same handler returning `inertia(component, props)`. Browsers that
navigate to it go through `src/proxy.ts` to the App Router catch-all
(`src/app/[[...path]]/page.tsx`), which runs the full kernel via `requirePage()` and
renders the React page registered for `component`; Inertia XHR visits and JSON go to
`/dispatch/...` and get the page object. Lazy and deferred props work like Laravel's.

```php
// app/Http/Controllers/CommunityLicenseController.php
public function __invoke(Workspace $workspace): Response
{
    abort_unless(CommunityLicense::shown(), 404);

    return Inertia::render('workspace/settings/CommunityLicense', [
        'workspace' => $workspace->toPageProps(),
        'paidFeatures' => CommunityLicense::paidFeatures(),
        'image' => CommunityLicense::OFFICIAL_IMAGE.':latest',
        'docker' => (bool) config('serveros.install.docker'),
    ]);
}
```

```ts
// next/src/server/http/controllers/CommunityLicenseController.ts (target code: not written yet)
export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(CommunityLicense.shown(), 404);

    return inertia('workspace/settings/CommunityLicense', {
        workspace: await workspace.toPageProps(),
        paidFeatures: CommunityLicense.paidFeatures(),
        image: `${CommunityLicense.OFFICIAL_IMAGE}:latest`,
        docker: Boolean(config('serveros.install.docker')),
    });
};
```

`Workspace::toPageProps()` is ported (async: `await workspace.toPageProps()`); the slice's
page controllers (`MachineController`, the Fortify/settings pages,
`WorkspaceSettingsController@appearance`) are worked examples. `CommunityLicense` itself
is not ported yet. Route::inertia routes (`settings/appearance`) render through this path.

- `Inertia::defer(fn)` → `Inertia.defer(() => ...)`, `Inertia::optional` →
  `Inertia.optional`, `Inertia::always` → `Inertia.always`; a plain closure prop →
  a function prop. `Inertia::flash` / `->with()` flashes work through the session.
- Shared props (`HandleInertiaRequests::share`) are in `src/server/http/shared.ts`.
- The React page: `next/src/ui/pages/<component>.tsx` (same path as
  `resources/js/pages/<component>.vue`) plus one line in `next/src/ui/pages/index.ts`.
  Until then the page renders a "not ported yet" view with its props, so the server
  side can be ported and tested first. Use `route()` from `@/ui/lib/route` (generated,
  same names and parameters as Ziggy/Wayfinder).

## 3. A form request

`formRequest({ prepare?, authorize?, rules, messages?, attributes?, after?, errorBag?,
stopOnFirstFailure? })` from `@/server/http/FormRequest`, in
`next/src/server/http/requests/<Name>.ts`. `resolve(req)` runs prepareForValidation,
authorize (false → 403 "This action is unauthorized."), then validation, and returns
`validated()`.

```php
// app/Http/Requests/UpdateWorkspaceRequest.php
public function authorize(): bool
{
    $workspace = $this->route('workspace');
    return $this->user()->can('manageSettings', $workspace);
}

public function rules(): array
{
    return ['name' => ['required', 'string', 'max:255']];
}
```

```ts
// next/src/server/http/requests/UpdateWorkspaceRequest.ts
export const UpdateWorkspaceRequest = formRequest({
    authorize: (req) => Gate.forUser(req.user<User>()).allows('manageSettings', req.routeParameter<Workspace>('workspace')),
    rules: () => ({
        name: ['required', 'string', 'max:255'],
    }),
});

// in the controller (PHP's type-hinted UpdateWorkspaceRequest $request):
const data = await UpdateWorkspaceRequest.resolve(req);
```

Validation messages are Laravel's, in the request's locale, from the same
`lang/` files (checked against PHP on ~14k cases). App rules live in
`next/src/server/rules` (`PersonName`, `UniqueEmail`, ...). `Rule::unique/exists/in/enum`,
`Password::defaults()`, closures (`(attribute, value, fail) => ...`) and `after`
callbacks (`(validator) => validator.errors().add(...)`) all work.

## 4. A model hook

Models are in `next/src/server/models/` (all 94 exist). Hooks go in `booted()`, in the
same order as PHP. Hook bodies that need unported code are `notPortedHook(...)` in
`models/hooks/<Model>.ts`, so they throw `NotPortedError` instead of silently doing
nothing; replace the body when the domain is ported.

```php
// app/Models/Workspace.php
protected static function booted(): void
{
    static::saving(function (Workspace $workspace): void {
        if (! $workspace->isDirty('trial_ends_at') || $workspace->trial_ends_at === null) {
            return;
        }
        $workspace->trial_last_ends_at = $workspace->trial_ends_at;
        if ($workspace->exists && $workspace->trial_ends_at->isFuture()) {
            $workspace->forceFill(array_fill_keys(self::TRIAL_REMINDER_FLAGS, null));
        }
    });
}
```

```ts
// next/src/server/models/Workspace.ts
protected static override booted(): void {
    this.saving((workspace: Workspace) => {
        if (!workspace.isDirty('trial_ends_at') || workspace.trial_ends_at == null) return;
        workspace.trial_last_ends_at = workspace.trial_ends_at;
        if (workspace.exists && workspace.trial_ends_at.isFuture()) {
            workspace.forceFill(Object.fromEntries(Workspace.TRIAL_REMINDER_FLAGS.map((flag) => [flag, null])));
        }
    });
}
```

- Attributes are typed through declaration merging (`interface Workspace extends
  WorkspaceAttributes {}` + `class Workspace extends Model`); reads/writes go through
  casts (`Carbon` for dates, enums, json, encrypted...).
- Queries return promises: `await Machine.query().where(...).get()`, relations are
  thenable: `await machine.workspace()`, or `await machine.related<Workspace>('workspace')`
  for the cached lazy load (PHP's `$machine->workspace`).
- A PHP method that is sync only because Eloquent lazy-loads becomes `async` here
  (`StatusSubscriber.confirmUrl()`).

## 5. A queued job

`next/src/server/jobs/<Name>.ts`, `export class <Name> extends Job` with
`static phpClass`, plus one line in `jobModules` (`jobs/index.ts`) so the worker can
restore it from a queued payload.

```php
// app/Jobs/SendNtfy.php
class SendNtfy implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable;

    public int $tries = 3;
    public array $backoff = [10, 60];

    public function __construct(public string $title, public string $message, public ?string $url = null, public string $tag = 'bell') {}

    public function handle(): void
    {
        $request = Http::timeout(10);
        if (filled($token = config('services.ntfy.token'))) {
            $request = $request->withToken($token);
        }
        $request->post(rtrim(config('services.ntfy.server'), '/'), array_filter([...], fn ($value) => $value !== null))->throw();
    }
}
```

```ts
// next/src/server/jobs/SendNtfy.ts
export class SendNtfy extends Job {
    static override phpClass = 'App\\Jobs\\SendNtfy';

    override tries: number | null = 3;
    override backoff: number | number[] | null = [10, 60];

    constructor(public title: string, public message: string, public url: string | null = null, public tag = 'bell') {
        super();
    }

    override async handle(): Promise<void> {
        let request = Http.timeout(10);
        const token = config('services.ntfy.token');
        if (filled(token)) request = request.withToken(String(token));
        (await request.post(String(config('services.ntfy.server') ?? '').replace(/\/+$/, ''), body)).throw();
    }
}
```

- Dispatch: `await SendNtfy.dispatch('Hi', 'There')`, `.delay(...)`, `.onQueue(...)`,
  `dispatchSync`, `dispatchAfterResponse`. Constructor arguments must be serialisable;
  models serialise as `{class, id}` and are re-fetched, like `SerializesModels`.
- Unique jobs: `uniqueId()` / `uniqueFor`; failures go to `failed_jobs`; `failed(e)`.
- Tests: `Queue.fake()` then `Queue.assertPushed(SendNtfy, (job) => ...)`.
  `Http.fake({...})` for outgoing calls (`@/server/httpClient`).

## 6. A scheduled command

`next/src/server/console/commands/<ClassBasename>.ts` exporting `signature`,
`description` and `handle(cmd)`, plus one line in `commandModules`
(`console/kernel.ts`). The schedule entry already exists in `console/schedule.ts`
(`defineSchedule`, line for line with `routes/console.php`); once the command is
ported the scheduler runs it instead of skipping it.

```php
// app/Console/Commands/RollUpTraffic.php
protected $signature = 'traffic:roll-up';
protected $description = 'Count the sites\' traffic minutes that came in since the last run into their hours, so the 7 and 30 day views stay current';

public function handle(): int
{
    $hours = TrafficRollup::rollUp();
    $this->info("Wrote {$hours} traffic hours.");

    return self::SUCCESS;
}
```

```ts
// next/src/server/console/commands/RollUpTraffic.ts
export const signature = 'traffic:roll-up';
export const description = "Count the sites' traffic minutes that came in since the last run into their hours, so the 7 and 30 day views stay current";

export async function handle(cmd: CommandContext): Promise<number> {
    const hours = await TrafficRollup.rollUp();
    cmd.info(`Wrote ${hours} traffic hours.`);
    return Command.SUCCESS;
}

// console/kernel.ts
RollUpTraffic: () => import('./commands/RollUpTraffic'),
```

- `$this->argument('x')` / `option('y')` / `info/line/warn/error/table/confirm/ask`
  have the same names on `cmd`.
- Run it: `npm run artisan -- traffic:roll-up`; the worker (`npm run worker`) ticks the
  scheduler every second with Laravel's overlap and one-server locks.
- Tests: `await artisan('traffic:roll-up').assertSuccessful()` /
  `.expectsOutput('Wrote 3 traffic hours.')` (`@/server/console/kernel`).

## 7. A notification

`next/src/server/notifications/<Name>.ts`, `extends Notification` with `via()` and
`toMail()` (all 9 app notifications are ported; this is the pattern for new ones).

```php
// app/Notifications/EmailChanged.php
public function via(object $notifiable): array { return ['mail']; }

public function toMail(object $notifiable): MailMessage
{
    $line = "The email on your ServerOS account was changed to {$this->newEmail}. ...";
    $support = (string) config('mail.support.address');
    $note = "If you didn’t do this, email {$support} straight away and we’ll help you get your account back.";

    return BrandMail::apply((new MailMessage)
        ->subject('Your ServerOS email was changed')
        ->greeting("Hi {$this->name},")
        ->line($line)
        ->line($note), ['image' => 'verify', 'heading' => 'Your email was changed', 'paragraphs' => [$line], 'note' => $note]);
}
```

```ts
// next/src/server/notifications/EmailChanged.ts
export class EmailChanged extends Notification {
    static override phpClass = 'App\\Notifications\\EmailChanged';

    constructor(public name: string, public newEmail: string) {
        super();
    }

    override via(): string[] {
        return ['mail'];
    }

    override toMail(): MailMessage {
        const line = `The email on your ServerOS account was changed to ${this.newEmail}. ...`;
        const support = String(config('mail.support.address') ?? '');
        const note = `If you didn’t do this, email ${support} straight away and we’ll help you get your account back.`;
        return BrandMail.apply(new MailMessage().subject('Your ServerOS email was changed').greeting(`Hi ${this.name},`).line(line).line(note), {
            image: 'verify', heading: 'Your email was changed', paragraphs: [line], note,
        });
    }
}
```

- Send: `await notify(user, new EmailChanged(...))` (`$user->notify`), or
  `await Notification.route('mail', address).notify(...)`. `ShouldQueue`
  notifications go through the queue.
- Tests: `Notification.fake()`, `Notification.assertSentTo(user, EmailChanged, (n) => ...)`.
  Mailables: `Mail.fake()`, `Mail.assertSent(...)`; rendered HTML/text match the Blade
  views (`mail/brandViews.ts`).

## 8. An MCP tool

The MCP core is ported (`next/src/server/mcp/`): `McpServer`, `Tool`, `Schema`,
`ToolRegistry`, `ToolGroup`, `McpContext`, `Present`, `Scopes`, `ToolError`. Each tool is
one module at the registry's path:
`App\Mcp\Tools\Log\GetLogStats` → `next/src/server/mcp/tools/Log/GetLogStats.ts`.

```php
// app/Mcp/Tools/Log/GetLogStats.php
final class GetLogStats extends Tool
{
    public const DEFAULT_TOP = 25;

    public function name(): string { return 'get_log_stats'; }
    public function title(): string { return 'Count log lines'; }
    public function description(): string { return 'Counts the log lines ...'; }

    public function inputSchema(): array
    {
        return Schema::object([
            ...LogQuery::schema(' Default: a day before until (or now).'),
            'top' => Schema::integer('How many services to list (1–100, default '.self::DEFAULT_TOP.').', 1, 100),
        ]);
    }

    public function handle(McpContext $context, array $arguments): array
    {
        return LogQuery::reachable($context->workspace, fn () => $this->stats($context, $arguments));
    }
}
```

```ts
// next/src/server/mcp/tools/Log/GetLogStats.ts
export class GetLogStats extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Log\\GetLogStats';
    static readonly DEFAULT_TOP = 25;

    name() { return 'get_log_stats'; }
    title() { return 'Count log lines'; }
    description() { return 'Counts the log lines ...'; }

    override inputSchema() {
        return Schema.object({
            ...LogQuery.schema(' Default: a day before until (or now).'),
            top: Schema.integer(`How many services to list (1–100, default ${GetLogStats.DEFAULT_TOP}).`, 1, 100),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>) {
        return LogQuery.reachable(context.workspace, () => this.stats(context, args));
    }
}
```

The contract:

- **Everything that touches the database is async**: `handle`, and on the context `can`,
  `require`, `client`, `machine`, `service`, `services`, `describeService`, `record`,
  `within`, `waitForJob`. `enabled()` may return a promise.
- **`$this->validate($arguments, $rules, $messages)`** is `await this.validate(args, rules, messages)`
  on `Tool`; it throws `ToolError('Invalid arguments: ...')` like PHP.
- **`#[NotAudited('why')]`** on a tool is `static override notAudited = 'why';`. A write
  tool without it must record (`context.record(...)`), or the coverage check fails the test.
- **Register the group**: the tool group (`App\Mcp\Tools\LogTools`) is a `ToolGroup`
  object exported under its PHP basename from `mcp/tools/LogTools.ts`, and one line in
  `mcp/tools/index.ts` adds it. `config('mcp.groups')` holds PHP class names; a group that
  isn't listed there is skipped, and so are its `api/v1` routes (they answer 501 until then).
- **`toolRegistry()`** builds a fresh registry each call (no singleton), so a test that
  sets `config({ 'mcp.groups': [...] })` sees only those groups.
- Keep names, titles, descriptions and schemas byte-identical: clients and the snapshot in
  `tests/Unit/Mcp/ToolDefinitions.test.ts` (against `port/manifest/mcp_tools.json`) depend on them.
- Test with `mcpKey()` / `mcpRequest()` / `mcpCall()` from `@tests/harness` (ports of
  `tests/Pest.php`); `mcpKey(workspace, user, scopes)` takes `null` for the owner.

## 9. A Pest test

`tests/Feature/Foo/BarTest.php` → `next/tests/Feature/Foo/Bar.test.ts` (drop `Test`
from the file name; parity maps files this way). Keep every test name byte-identical:
`test('x')` → `test('x')`, `it('x')` → `it('x')` (parity matches on the junit name,
`it x`). Datasets: `pestTest(name, cases, fn)` / `pestIt(...)` name each case like Pest
(` with data set "(...)"`). A test that can't run yet stays as `test.todo('exact name')`
(or `pestTodo(name, cases)`), so it counts as missing, never as passing.

```php
// tests/Feature/LocaleTest.php
test('only languages ServerOS speaks can be chosen', function () {
    $this->post('/locale', ['locale' => 'xx'])->assertSessionHasErrors('locale');
});

test('the server’s own messages come in the chosen language', function () {
    $this->withCredentials()
        ->withUnencryptedCookie(SetLocale::COOKIE, 'es')
        ->postJson('/locale', ['locale' => ''])
        ->assertJsonPath('errors.locale.0', fn (string $message) => str_contains($message, 'obligatorio'));
});
```

```ts
// next/tests/Feature/Locale.test.ts
test('only languages ServerOS speaks can be chosen', async () => {
    (await post('/locale', { locale: 'xx' })).assertSessionHasErrors('locale');
});

test('the server’s own messages come in the chosen language', async () => {
    (await withCredentials().withUnencryptedCookie(LOCALE_COOKIE, 'es').postJson('/locale', { locale: '' })).assertJsonPath('errors.locale.0', (message: string) =>
        message.includes('obligatorio'),
    );
});
```

What every test gets for free (`tests/setup.ts`, like `TestCase` + `RefreshDatabase`):
a fresh migrated in-memory SQLite database, phpunit.xml's env, config reset, all
fakes and container instances forgotten, the clock back to real time, a new session
and client, `MailExchangers`/`TxtRecords` fakes, a temp install dir, and the audit
coverage check on every request.

| Pest / Laravel | `@tests/harness` |
|---|---|
| `$this->get/post/put/patch/delete($uri, $data, $headers)` | `await get/post/put/patch/delete(uri, data, headers)` |
| `getJson/postJson/...`, `json()` | same names |
| `$this->actingAs($user)->...` | `actingAs(user).post(...)` (chainable) |
| `withHeaders`, `withSession`, `withCookie`, `withUnencryptedCookie`, `withCredentials`, `from`, `followingRedirects`, `withoutDefer` | same names |
| `assertOk/Created/NoContent/Forbidden/NotFound/Unprocessable/Status` | same |
| `assertRedirect`, `assertRedirectToRoute`, `assertSessionHas(Errors)`, `assertSessionHasNoErrors` | same |
| `assertJson`, `assertExactJson`, `assertJsonPath`, `assertJsonCount`, `assertJsonValidationErrors`, `assertJson(fn (AssertableJson $j) => ...)` | same |
| `assertInertia(fn (Assert $page) => $page->component(...)->where(...)->has(...))` | same, `etc()` and interaction rules included |
| `assertCookie($name, $value, encrypted: false)` | `assertCookie(name, value, false)` |
| `assertDatabaseHas/Missing/Count`, `assertModelExists/Missing` | same (async) |
| `User::factory()->create()` | `await UserFactory.new().create()` / `factory(User)` (`@tests/factories`) |
| `$this->travelTo(...)`, `$this->travel(5)->minutes()`, `freezeTime` | `travelTo`, `travel(5).minutes()`, `freezeTime` |
| `config([...])` | `config({...})` |
| `Route::post('test/...', fn ...)->middleware([...])` | `testRoute('post', 'test/...', handler, { middleware, bindings })` |
| `Http::fake`, `Queue::fake`, `Mail::fake`, `Notification::fake`, `Event::fake`, `Storage::fake` | same names on the facades |
| `$this->artisan('x')->assertSuccessful()` | `await artisan('x').assertSuccessful()` |
| `assertAuthenticated()`, `assertGuest()`, `assertAuthenticatedAs($u)` | same (async) |
| `expect(...)->toBe(...)` | Vitest `expect` (same matcher names for the common ones) |
| `mcpKey/mcpRequest/mcpCall` (tests/Pest.php) | same names; `ownLogStore`, `viewAsUrl` throw `NotPortedError` until their code is ported |
| `$this->skipUnlessFortifyHas('x')` | `test.skipIf(fortifyLacks('x'))(...)` |

PHP fakes in `tests/Support/Fake*.php` are ported in `next/tests/Support/`.

## 10. Cheat sheet

| Laravel | here |
|---|---|
| `config('a.b')`, `env('X')` | `config('a.b')` (`@/server/laravel/config`), `env('X')` (`@/server/laravel/env`) |
| `__('key', [...])`, `trans_choice` | `__`, `transChoice` (`@/server/laravel/translator`) |
| `now()`, `Carbon::parse`, `CarbonImmutable` | `now()` (`@/server/laravel/clock`), `Carbon.parse` (`@/server/laravel/carbon`), always immutable |
| `Str::slug`, `Str::random`, `str()` | `Str.slug`, ... (`@/server/laravel/str`) |
| `Crypt::encrypt/decrypt(String)` | `encrypt/decrypt/encryptString/decryptString` (`@/server/laravel/encrypter`) |
| `Hash::make/check` | `Hash.make/check` (`@/server/laravel/hash`, `$2y$` bcrypt) |
| `URL::signedRoute/temporarySignedRoute` | `URL.signedRoute/...` (`@/server/laravel/url`) |
| `route('name', [...])`, `url('/x')` | `route('name', {...})`, `url('/x')` (`@/server/http/router`); client: `@/ui/lib/route` |
| `Cache::remember/lock/add`, `RateLimiter::attempt` | `Cache.remember/lock/add`, `RateLimiter.attempt` (async) |
| `DB::table('x')`, `DB::transaction` | `db().selectFrom('x')` (Kysely, `@/server/db`), `transaction(fn)` |
| `Model::query()->...` | `Model.query()...` (`@/server/orm`) |
| `Http::post(...)` | `await Http.post(...)` (`@/server/httpClient`) |
| `Log::warning`, `report($e)` | `Log.warning`, `report(e)` (`@/server/log`) |
| `Event::dispatch(new X)` | `await Event.dispatch(new X(...))` (`@/server/events`) |
| `Storage::disk('local')->put` | `Storage.disk('local').put` (`@/server/storage`) |
| `$workspace->hasFeature(...)`, `limitOf(...)` | same methods on `Workspace` (ask the workspace, not the plan) |

When something you need isn't in the table, find the PHP class in `port/FACTS.md` or
`port/manifest/`, check `port/STUBS.md`, and port it into the matching folder with
its own tests.

## 11. UI porting (Vue page or component → React)

The React UI lives in `next/src/ui`, mirroring `resources/js` path for path:
`resources/js/components/machines/ServiceRow.vue` → `next/src/ui/components/machines/ServiceRow.tsx`,
`resources/js/pages/workspace/Machines.vue` → `next/src/ui/pages/workspace/Machines.tsx`
(+ one line in `next/src/ui/pages/index.ts`). Same file names, same exported names,
same Tailwind classes, same copy. A page is done when it looks the same as the Vue
page in light and dark mode and does the same things.

### How a page gets on screen

- Browser load: `proxy.ts` runs the kernel (`server/http/pageRender.ts`), so cookies
  and status reach the browser, parks the Inertia page, and the App Router catch-all
  (`app/[[...path]]/page.tsx`) renders it through `PageRenderer`: `I18nProvider` →
  `@inertiajs/react`'s `<App>` → `ViewingAsFrame` + the layouts `pickLayout()` chooses
  by page name (same rules as `resources/js/app.ts`) → the page component.
- From then on it is the Inertia 3 client (`@inertiajs/react`, the same version the
  Vue app used): links, visits, form posts, partial reloads, deferred props, polling
  and history go to the kernel through `/dispatch` with `X-Inertia`, exactly as in
  the Vue app. There is no per-route `page.tsx` and no `router.refresh()`.
- A page has no loader of its own on the client: its props are what the PHP
  controller (ported in `server/http/controllers`) returned. Port the page against
  `defineProps`; if the controller isn't ported yet the route answers 501.

### Imports

| Vue | React |
|---|---|
| `@inertiajs/vue3` (`Head, Link, Form, router, useForm, usePage, usePoll, setLayoutProps, useHttp, Deferred, WhenVisible`) | `@/ui/lib/inertia` (same names; `@inertiajs/react` underneath, plus our `Head`) |
| `laravel-vue-i18n` `trans`, `transChoice`, `trans_choice`, template `$t()` / `$tChoice()` | `@/ui/lib/i18n` `trans`, `transChoice`, `trans_choice` (same placeholders and plural rules) |
| `@/routes/a/b` (Wayfinder) `{ show }` | `@/ui/routes/a/b` `{ show }`: generated (`npm run gen:ui-routes`), same exports, `.url()`, `.form()`, `.get()...`; reserved words keep Wayfinder's `Method` suffix |
| `@/actions/App/Http/Controllers/X` | the same route through `@/ui/routes/...` (find the name in `src/ui/lib/routes.generated.ts` by URI) or `route('name', params)` from `@/ui/lib/route` |
| `@/components/ui/<x>` (reka-ui) | `@/ui/components/ui/<x>` (Radix, same component names, variants and classes) |
| `@lucide/vue` | `lucide-react` (same icon names) |
| `@/lib/solarIcons` | `@/ui/lib/solarIcons` (`npm run gen:solar-icons`) |
| `simple-icons`, `marked`, `dompurify`, `canvas-confetti`, `echarts` | same packages |
| `@/lib/<x>`, `@/composables/<x>`, `@/types` | `@/ui/lib/<x>`, `@/ui/composables/<x>`, `@/ui/types` |
| `foo.svg?raw` | `foo.svg` (resolves to the generated `foo.svg.ts`; `npm run gen:svg`) |
| `import.meta.glob('vendor/serveroshq/*/...')` (package slots, copy) | `packageModules(kind)` from `@/ui/extensions` (empty until a package registers) |
| `@vueuse/core` `useMediaQuery`, `useClipboard`, `useEventListener` | `@/ui/lib/hooks` (plus `useMounted`, `useWatch`) |
| `<Transition name="x">` | `<Transition name="x">` from `@/ui/lib/transition` (same `x-enter-from/-active/-to` classes) |
| `vue-sonner` / `toast` | `toast` from `@/ui/lib/toast` (NotchToaster shows it) |

Plain `.ts` modules (no `vue` import) port mechanically:
`node port/scripts/port-ts.mjs resources/js/components/machines/machines.ts` copies
them with the imports above rewritten. Files that import `vue` need the rules below.

### Component rules

- `<script setup>` + template → one function component, `export default function Name(props)`.
  `defineProps<T>()` → the props type; `withDefaults` → default values in the destructuring.
- `class` → `className`; `:class="[a, { b: cond }]"` → `cn(a, cond && 'b')` (`@/ui/lib/utils`);
  `:style="{ fooBar: x }"` → `style={{ fooBar: x }}`. Keep every class string as is.
- `v-if`/`v-else` → ternaries; `v-show` → `hidden` attribute or a class; `v-for` → `.map()` with a `key`;
  `v-html` → `dangerouslySetInnerHTML`; `@click.prevent` → call `e.preventDefault()`; `@keydown.enter` → check `e.key`.
- Events: `defineEmits` `emit('close')` → an `onClose?()` prop; `emit('pick', x)` → `onPick?.(x)`.
- `v-model` on our components (`defineModel`): the default model → `value` + `onValueChange(v)`;
  a named model `v-model:open` → `open` + `onOpenChange(v)`, `v-model:foo` → `foo` + `onFooChange(v)`.
  On native inputs: `value` + `onChange={(e) => set(e.target.value)}`.
- Slots: default → `children`; `#name` → a `name: ReactNode` prop; scoped slots (`#row="{ item }"`) →
  render props (`row={(item) => ...}`).
- State: `ref` → `useState`; `computed` → a plain `const` (or `useMemo` if costly); `watch(x, cb)` →
  `useWatch(x, cb)` (skips the first run like Vue) or `useEffect`; `watchEffect` / `onMounted` →
  `useEffect`; `onBeforeUnmount` → the effect's cleanup; template refs → `useRef`; `defineExpose` →
  `useImperativeHandle` on a `ref` prop; `nextTick` → an effect or `requestAnimationFrame`;
  `provide/inject` → context; `<Teleport to="body">` → `createPortal` after mount.
- Module-level `ref`s shared between components are external stores read with
  `useSyncExternalStore` (see `@/ui/lib/toast.ts` and `@/ui/composables/useAppearance.ts`).
- Declare things before the hooks that use them; hooks never go inside conditions.
- Inertia forms: `useForm` is the React flavour: `form.email` → `form.data.email`,
  `form.email = x` → `form.setData('email', x)`; `errors`, `processing`, `isDirty`, `reset()`,
  `post(url, opts)`, `transform()` keep their names. `<Form v-bind="store.form()" v-slot="{ errors, processing }">`
  → `<Form {...store.form()}>{({ errors, processing }) => ...}</Form>` (`resetOnSuccess`,
  `onSuccess`, `onError` keep their names).
- `$page.props.x` / `usePage().props.x` → `const page = usePage(); page.props.x` in a component.
  Plain functions that read the page outside a component use `currentPage()` from `@/ui/lib/inertia`.
- Layout props: `defineOptions({ layout: { title: trans('Sign in') } })` →
  `Login.layout = () => ({ title: trans('Sign in') })` (a function, so `trans()` runs in the page's
  language). `setLayoutProps({...})` → the same call inside `useEffect`.
- `<Head :title="x" />` → `<Head title={x} />` (renders `<title>`, server side too).
- `v-focus` → `autoFocus` (or a ref focused in an effect).
- No `trans()` at module scope: the language is set when the page renders. Build copy maps inside
  the component or a function.
- Pages render on the server first. Anything that reads `window`, `document`, `localStorage` or the
  clock goes in an effect or an event handler, or the output must not depend on it (use
  `useMounted()`; mark live relative times with `suppressHydrationWarning`).
- Raw `fetch` to JSON endpoints stays as it was: the CSRF token is in `<meta name="csrf-token">` and
  the `XSRF-TOKEN` cookie is set on page loads.
- A `<style>` / `<style scoped>` block goes into `next/src/ui/styles/components.css` under a class
  on the component's root (`.notch-dock .notch {...}`); it is imported by `app.css`.
- Import every component you use: TypeScript catches a missing import in React (unlike Vue).
- Radix differences (the primitives keep reka's names otherwise): `modelValue`/`update:modelValue` →
  `value`/`onValueChange` (Select, RadioGroup), `checked`/`onCheckedChange` (Checkbox),
  `open`/`onOpenChange` (Dialog, Sheet, Popover, DropdownMenu), `Input` is a plain input,
  `InputOTP` `onChange(value)`, `SelectMenu` `onValueChange` + `onChange`, `useSidebar()` returns
  plain values, `PopoverContent` portals itself (drop `PopoverPortal`), `as` → `asChild`.
  Named slot `#indicator-icon` → `indicatorIcon` prop.

### Before and after

```vue
<!-- resources/js/pages/errors/Error.vue (excerpt) -->
<script setup lang="ts">
import { trans } from 'laravel-vue-i18n';
import { Head } from '@inertiajs/vue3';
import { RotateCw } from '@lucide/vue';
const props = defineProps<{ status: number; home: { href: string; label: string } }>();
const message = computed(() => copy[props.status] ?? copy[500]);
const retry = computed(() => [419, 429, 500, 503].includes(props.status));
</script>
<template>
    <Head :title="message.title" />
    <button v-if="retry" type="button" :class="appButtonClasses('primary', 'md', onBloom)" @click="reload">
        <RotateCw class="size-3.5" :stroke-width="2" />
        {{ status === 419 ? $t('Refresh') : $t('Try again') }}
    </button>
    <a v-else :href="home.href" :class="appButtonClasses('primary', 'md', onBloom)">{{ $t(home.label) }}</a>
    <footer v-if="$page.props.brand?.company">...</footer>
</template>
```

```tsx
// next/src/ui/pages/errors/Error.tsx (excerpt)
import { RotateCw } from 'lucide-react';
import { trans } from '@/ui/lib/i18n';
import { Head, usePage } from '@/ui/lib/inertia';

export default function Error({ status, home }: Props) {
    const page = usePage<SharedProps>();
    const message = copy()[status] ?? copy()[500];
    const retry = [419, 429, 500, 503].includes(status);
    return (
        <>
            <Head title={message.title} />
            {retry ? (
                <button type="button" className={appButtonClasses('primary', 'md', onBloom)} onClick={reload}>
                    <RotateCw className="size-3.5" strokeWidth={2} />
                    {status === 419 ? trans('Refresh') : trans('Try again')}
                </button>
            ) : (
                <a href={home.href} className={appButtonClasses('primary', 'md', onBloom)}>{trans(home.label)}</a>
            )}
            {page.props.brand?.company ? <footer>...</footer> : null}
        </>
    );
}
// next/src/ui/pages/index.ts
'errors/Error': () => import('./errors/Error'),
```

### Checking a port

- `npm run typecheck`, `npm run lint` (React hooks rules are on), `npm test`.
- Look at it: `DB_DATABASE=/tmp/panel.sqlite npm run migrate && DB_DATABASE=/tmp/panel.sqlite npm run seed`,
  then `DB_DATABASE=/tmp/panel.sqlite APP_URL=http://localhost:3000 npm run dev`, sign in as
  `test@example.com` / `password` (workspace `acme`, 4 machines). `window.__inertiaRouter` is the
  Inertia router in the browser console.
- Compare with the Vue page: copy the seeded file (a consistent copy: `sqlite3 a.sqlite ".backup b.sqlite"`
  or better-sqlite3's `backup()`, since the file is in WAL mode) and serve the Laravel app on it from
  the oracle container (`php artisan serve` drops env vars, so use PHP's server directly):

  ```sh
  ORACLE_ENV="-p 8011:8011 -v /tmp:/scratch -e DB_DATABASE=/scratch/oracle.sqlite -e APP_URL=http://localhost:8011 \
      -e CACHE_STORE=array -e QUEUE_CONNECTION=sync -e PHP_CLI_SERVER_WORKERS=4" \
    port/oracle/run.sh sh -c 'cd public && exec php -S 0.0.0.0:8011 ../vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php'
  ```

  (needs `public/build`, i.e. `npm run build` of the Vue app). Then
  `ORACLE_URL=http://localhost:8011 npm run e2e -- --project=laravel` shoots the same steps from the
  Laravel app into `port/screenshots/slice/laravel-*.png`, next to the `next-*.png` ones.
- Browser console: no hydration warnings, no React key warnings, no failed requests other than
  501s from controllers that aren't ported.
- Only one `next dev` can run in `next/` (Next 16 locks `.next/dev`); a symlinked copy of the
  project compiles but hangs on every request. Point a spec at a running server with
  `E2E_PORT=<port>` (Playwright reuses it). A spec that signs in more than five times a
  minute hits the login throttle: sign in once in `beforeAll` and share it with
  `test.use({ storageState })` (see `e2e/specs/ui-integrations-onboarding.spec.ts`).
- `npm run e2e` drives the slice (sign in, machines, a machine, settings, dark mode, sign out).
  The e2e server runs `QUEUE_CONNECTION=sync`, so a job a page dispatches runs inside the request:
  when `e2e/fixtures.ts` adds data that makes a page queue a job whose code isn't ported (the
  machine readme), seed the job's outcome too, or the page answers 500.

## 12. Lessons from the slice

The auth + workspace + machines slice proved the pattern. What a later agent must know:

- **Page loaders are the controllers.** The React app (`@inertiajs/react`) talks Inertia to
  `/dispatch` and the catch-all renders the first page through `requirePage()`. A page is done
  on the server when its controller returns `inertia(component, props)` with PHP's exact props.
  Don't add per-page `page.tsx` files.
- **Prove props against PHP, not against the tests.** Most Pest page assertions end in
  `->etc()`. Dump PHP's real props with an oracle probe: copy `port/oracle/probes/LeadProbeTest.php`
  (a Pest file run inside Laravel's TestCase: `port/oracle/run.sh vendor/bin/pest port/oracle/probes/YourProbeTest.php`),
  write the JSON to `next/tests/fixtures/...` and compare with `toEqual`
  (`next/tests/Unit/Http/PageProps.test.ts`). For plain values a PHP script works too
  (`port/oracle/run.sh php port/oracle/probes/carbon_humans.php`).
- **`undefined` is not `null`.** Undefined props vanish from the page JSON; PHP sends `null`.
  `req.session().get('x')` is undefined when missing: write `get('x', null)`.
- **Test names.** PHPUnit-class tests (`public function test_users_can_logout`) are named
  "Users can logout"; `it('x')` is matched as "it x" (use vitest's `it`). A Pest case you can't
  port yet is `test.todo` with a comment naming the missing controller; parity counts it missing.
- **The test client behaves like Laravel's.** One session store per test whose id follows the
  cookie, so `await post(route('logout'))` signs out for the next request; in a test body
  `auth()->logout()` is `await Auth.logout()`. The acting user is reset between tests. A test
  that needs a request scope without a request (`$this->get('https://evil.example/...')` style
  URL checks) uses `runScoped(fn, { request: new Request(url) })`.
- **Helpers added**: `UploadedFile.fake().image(name, w, h)` / `.create()` / `.reportingSize(kb)`
  (`->size()`) from `@tests/harness`; files go in `call(method, uri, params, cookies, files)`,
  not in `post()`'s data. `testRoute(method, uri, handler, { middleware })` is `Route::get(...)`
  in a test. `viewAsUrl(user)` is real.
- **Audit.** `AuditContext`, `Activity.record()`, `AccountEvent.record()` mark the request
  recorded (View as copies included); the harness fails any in-scope write that records
  nothing. Mirror `#[Audited]` / `#[NotAudited('why')]` with `export const audit = {...}`, and
  call `AuditContext.nothingChanged()` where PHP does.
- **Fortify lives in `server/fortify/`**: `Features`, `Fortify`, `LoginRateLimiter`, `timebox()`,
  the login pipeline (`runLoginPipeline`, `twoFactorChallengeResponse`, `needsTwoFactorChallenge`),
  `loginResponse` / `logoutResponse`, and the 2FA provider (`TWO_FACTOR_PROVIDER`). A new
  sign-in route ends in `loginResponse(req)`; a 2FA hand-off goes through
  `twoFactorChallengeResponse`. Vendor controllers are under `http/controllers/vendor/<Namespace>/`.
- **Swappable services use the PHP class name as the container key**
  (`app.instance('Laravel\\Fortify\\Contracts\\TwoFactorAuthenticationProvider', fake)`), which is
  how `Mockery::mock` + `app()->instance()` ports. `Socialite.swap()` mirrors `Socialite::swap`.
- **Extensions seam**: `extensions()` (`support/Extensions/Extensions.ts`, a container singleton,
  fresh per test) holds sign-in/sign-up hooks, page props and the nav/settings registries.
  Bound defaults for paid features live in `models/seams.ts` (`billing`, `trialCards`,
  `entitlements`, `customDomains.dashboardHostFor`).
- **Import cycles**: a middleware module that needs the kernel imports it lazily
  (`await import('../../kernel')`, see `simple.ts`); a top-level import cycle shows up as a
  TDZ "Cannot access X before initialization" in an unrelated module.
- **Foundation fixes made on the way** (now correct for everyone): model accessors
  (`static accessors`) read through the proxy (`user.avatar` was always null before);
  `Model.getPrevious()`; the baseline migration seeds the `install_identity` row like Laravel's;
  `Workspace.url()` follows the request scheme like `route()`; `Carbon.diffForHumans()` follows
  the app locale (de, es, hi, ko, zh-CN, pinned by `tests/fixtures/laravel/carbon_locales.json`).
- **`whereIn(col, subqueryBuilder)` uses the subquery's `select()`**, like Laravel
  (`Builder.toSubquery()`; fixed after wave 2). A subquery with no `select()` compiles bare, so
  `modifyQuery((qb) => qb.select('user_id'))` still works; don't use both. A raw aggregate column is
  `select('actor_email', sql\`max(actor_name) as actor_name\`)`.
- **`route()` after a test request** uses APP_URL, while Laravel's URL generator keeps the last
  request's root: for a host-less route asserted after a request on another host, build it as
  `response.request.root() + route(name, params, false)`.
- **Method names that are reserved words** (`export`, `import`): export the handler under another
  name and re-export it: `export { exportCsv as export };`.
- **`followingRedirects()`** applies to the next request only, like Laravel's.

### Lessons from the shared components (ui-shared)

- **`watch(x, cb, { immediate: true })`**: `useWatch` skips the first run, and calling setState
  straight in an effect fails lint (`react-hooks/set-state-in-effect`). Put the body in a
  `useEffectEvent` and start it with `setTimeout` from `useEffect([x])`
  (`AppVariablesDialog`, `UpdatesDialog`).
- **Route parameters are encoded by `route()`**. Wayfinder didn't encode them, so Vue code passes
  `service: encodeURIComponent(name)`; here pass the raw value or it is encoded twice.
- **`--reka-*` CSS variables** in copied classes (`min-w-(--reka-dropdown-menu-trigger-width)`):
  the dropdown, select and tooltip primitives alias them to `--radix-*` already; a primitive that
  doesn't needs the alias in `style` (see `rekaAliases` in `ui/dropdown-menu`).
- **Attribute fallthrough**: Vue puts `class`, `aria-label` etc. on a child's root without
  the child declaring them. When the Vue caller passes one, the React child needs the prop
  (`CpuBar` and `ThemePreview` take `className`, `TickBox` takes `aria-label`).
- **A prop and a slot with one name** (`label` and `#label`): if the slot replaces more than the
  text, add a `<name>Slot` prop (`machines/settings/SettingsRow` `labelSlot`, like `ServiceCard`
  `logoSlot`); if it only fills the same element, one `ReactNode` prop does (`SettingsItemRow`).

### Lessons from the daemon side (fleet-core)

- **`DaemonJobQueue`** (`support/DaemonJobQueue.ts`) takes PHP's named arguments as one
  options object: `queue(machine, user, kind, job, service, timeoutSecs, { then, meta, hold,
  trigger, audit, secretEnv })`, `deploy(machine, user, job, { hold, trigger, noCache, meta,
  snapshot })`. Resolve it with `DaemonJobQueue.make()` (the container, so a test can bind a fake).
- **`defer()`** is `laravel/defer.ts` (runs after the response; at once outside a request). As in
  Laravel it is skipped for an error response (400 or more); `defer(fn, { always: true })` is `->always()`.
- **Calling a later domain's service**: resolve it from the container under its PHP class name
  (`app.make(phpClass, () => new X())`, so a test can bind a fake) and let the owner's stub
  throw `NotPortedError`. (`support/daemon/seam.ts` did this for same-wave services; removed once
  CloudServers and IntegrationProviders landed.)
- **Raw request bodies**: `req.getContentBytes()` gives the bytes (binary uploads, signatures);
  `getContent()` is the decoded string.
- **`$this->call()` in Pest sends only the server variables you give it**, never the default
  headers `withToken()` set; the TS client always adds them, so drop the header first
  (`testClient().withoutHeader('Authorization')`) when a case calls without a token.
- **`orderByRaw(sql\`...\`)` always appends `asc`**; for a raw descending order use
  `orderBy(sql\`...\`, 'desc')`.
- **A JSON 500 in a test hides the exception.** To see it, register a renderer for a moment:
  `addExceptionRenderer((_r, e) => { console.log(e); return null; })` from `@/server/http/kernel`.

### Lessons from integrations (integrations-core)

- **PHP interfaces on a class become a `contracts` list plus a guard.** A provider lists the
  interfaces it implements by short name (`override readonly contracts = ['PostsToChannels',
  'HasAccountPage'] as const`), and each contract module exports a guard that narrows:
  `postsToChannels(provider)` is `$provider instanceof PostsToChannels`. RoutesIncidents
  implies DeliversEvents. A class-specific `instanceof` (PagerDutyProvider, LinearProvider)
  stays an `instanceof`.
- **`Integration::provider()` is `integration.integrationProvider()`** (a model method named
  `provider` would shadow the column). It reads the container, so a module that calls it
  outside a request imports `@/server/support/Integrations/IntegrationProviders` for its side
  effect.
- **PHP `==` on arrays** (settings compared before saving) is `looseEquals(a, b)` in
  `support/Integrations/php.ts`; `===` on arrays compares order too, so `JSON.stringify` both.
- **`Sleep::fake()`** in a test is `app.instance('sleep', { usleep: () => undefined })`: the
  HTTP client's retry backoff sleeps through that binding.
- **`$this->mock(X::class, ...)`** is `app.instance(X.KEY, { method: vi.fn(...) })` when the
  code resolves X with `X.make()`; check `toHaveBeenCalledTimes` for `->once()`.
- **A query builder in `whereIn`/`whereNotIn` keeps its `select()`** now (fixed after wave 2;
  it used to compile `select from ...`).
- **`route()` in a test after a request**: PHP's URL generator keeps the last request's
  host, so a route with no domain comes out on that host (`https://cloud.serveros.test/...`);
  the TS `route()` outside a request uses `app.url`. Compare against the literal URL when a
  case checks a redirect_uri the handler built inside the request.
- **`->header('Cache-Control', 'no-store')`** goes out from Symfony as `no-store, private`;
  write that whole value.

### Lessons from the machine panels (ui-machine-panels)

- **Autosave forms** (`form.x = v; save()` with `await nextTick()` and `form.isDirty` /
  `form.processing` checks): React's `useForm` submit reads its own data ref, which `setData`
  updates at once, but `isDirty` and `processing` are the previous render's. Use
  `useAutosaveForm` (`components/machines/settings/autosave.ts`): it keeps the latest data, the
  saved snapshot and the in-flight / queued flags in refs. Refs a custom hook returns must be named
  `...Ref`, or the `react-hooks/immutability` lint rule refuses writes to `.current`.
- **Fresh props after a visit**: in `onSuccess(page)` read `page.props`, not the component's
  props (React may not have re-rendered yet when `onSuccess` / `onFinish` run).
- **Route groups**: a generated facade's default export (`@/ui/routes/workspace/machines`) has
  only its own routes; import a child group from its module
  (`@/ui/routes/workspace/machines/status-page/image`), where Wayfinder chained
  `machinesRoutes.statusPage.image`.
- **Seeing a page whose loader isn't ported**: answer its Inertia visit in Playwright with the
  live app's shared props plus PHP's props from a probe (`serve()` in
  `e2e/specs/ui-machine-panels.spec.ts`). Drop `deferredProps` (and the merge keys) from the page
  object you borrow the shared props from, or the client keeps reloading that page's deferred
  props on yours.
- **Wait for hydration before a click**: under `next dev` a click on a server-rendered link
  before React hydrates is a full document load, not an Inertia visit, so a Playwright route
  set up for the visit never fires (flaky only on a cold compile). Wait for
  `window.__inertiaRouter` after `page.goto` (`hydrated()` in `e2e/specs/ui-machine-panels.spec.ts`).

### Lessons from workspace and team (workspace-team)

- **Run vitest from `next/`** (`cd next && npx vitest run Feature/X.test.ts`); from another
  directory the `@/` aliases don't resolve ("Cannot find package '@/server/...'").
- **Request-scoped memos don't reach the test.** Each request and command runs in its own scope,
  so a `Cache.memo()` (or `setScoped`) value the test's code read earlier stays stale after a
  request changes it; PHP's tests share one app and see the change. Where PHP relies on that
  (CustomDomains' map), keep a process-wide generation that a forget bumps.
- **`REMOTE_ADDR` before TrustProxies**: `req.remoteAddr()` is the socket's address (PHP's
  `$request->server('REMOTE_ADDR')`); `req.ip()` is after trusted proxies.
- **Route `->scopeBindings()`** isn't in the generated route: check the child belongs to the
  parent in the handler and answer 404.
- **A blocked case can keep its body**: `test.todo(name)` with the blocker in a comment, and,
  where it's worth it, the body as an exported function next to it, so the owner of the blocker
  only swaps them.

### Lessons from apps and services (ui-apps-services)

- **Fixture specs under `next dev`**: an edit anywhere in the tree (other people's ports) makes
  Fast Refresh refresh the route, and a full load of a page whose loader answers 501 is the 501
  text. Pass the HMR socket's messages on but drop the updates and reloads
  (`page.routeWebSocket(/\/_next\/[\w-]*hmr/, ...)` in `e2e/specs/ui-apps-services.spec.ts`);
  dropping the socket altogether keeps the page from hydrating.
- **Deferred props in a fixture**: answer the partial reload with the deferred keys and without
  `deferredProps`, or the client asks for them again in a loop.
- **`useEffectEvent` functions are for effects only**: calling one from a plain async function
  (a poll, a fetch's follow-up) fails the hooks lint. Keep the latest callback in a ref instead
  (`const finishedRef = useRef(onFinished); useEffect(() => { finishedRef.current = onFinished; });`).
- **`Date.now()` in a handler** can still trip `react-hooks/purity` when the compiler can't tell
  the function isn't called in render; read the clock through a module-level helper.

### Lessons from apps and deploys (apps-deploy)

- **A big tool group's definitions can come from the manifest**: `mcp/tools/Deploy/definitions.ts`
  holds each tool's title, description and input schema as `port/manifest/mcp_tools.json` has
  them, and `DeployTool` reads them, so `tests/Unit/Mcp/ToolDefinitions.test.ts` passes without
  re-typing long descriptions. Scope, permission, destructive and openWorld still come from the
  tool class (check them against the manifest's flags).
- **A PHP test that reads a sent job with `json_decode(..., true)` sees `{}` as `[]`**. The wire
  sends `files` and `env` as objects (`DaemonJobQueue::MAPS`), so the TS assertion is `toEqual({})`.
- **`call(method, uri, [], [], [], server, $body)` with a JSON content type**: the harness now reads
  the input from the body, as Laravel's `getInputSource()` does (only when no parameters are given).

### Lessons from the wave 3 integration

- **When your blocker lands, flip the `test.todo` yourself**: the integrator found about 40
  todos whose controller or tool had been ported by a same-wave domain. Before you finish,
  look up each todo's named blocker in `next/scripts/registry-status.ts` output; a reason that
  names something already ported is a bug in the file.
- **`assertRedirect(uri)` resolves both sides** like Laravel's `url()->to()`: a relative
  `Location` (`/northwind/projects`) matches `assertRedirect('/northwind/projects')` and its
  absolute form.
- **A PHP query's `select([...])` can change behaviour**: `PruneLogs` loads workspaces with only
  `id` and `plan`, so a trial workspace has no trial columns and gets no-plan limits. Keep the
  same columns when a model method reads attributes.
- **A plain PHP test that sets `app()->instance('request', $request)`**: build a `Request`, set
  `request.route = { def: routeByName(name)!, parameters: {}, bound: {} }` when the code checks
  the route, and run it under `runScoped(() => { setScoped('request', request); ... })`.

### Lessons from integrations-devnet

- **A stub job whose `dispatch()` threw is often called without `await`**. Once the real
  `Job` lands, its `dispatch()` returns a `PendingDispatch` that only runs on a microtask, so
  the job runs after the response and a test reading its effects fails. Add `await` at the
  call site (the gateway's `SyncGitLabHooks.dispatch` needed it).
- **`app.make(key, factory)` caches what the factory made**. For PHP's `app(X::class)` on a
  class with no binding, use `app.bound(key) ? app.make(key) : new X()` so a test's
  `app.instance(key, fake)` still wins and nothing leaks between calls.
- **`with('machine:id,name')`** isn't supported by the ORM; load the whole relation.
- **An async address pin** (HostResolver, `PinnedAddress.options`) can't go in `request()`,
  which is sync: override `send()`, keep the options on the client, and add them in
  `request()` (GitLab, n8n, Grafana, OpenBao clients).

### Lessons from services and scaling (services-scaling)

- **A property or method named `then` makes an object thenable**. `await` on an object with
  a `then` (a DaemonJobQueue options bag, a ServiceWork result) calls it instead of returning
  the object. Keep such objects out of `async` return values, or return them inside a wrapper.
- **Byte-exact ports work on latin1 strings**. `DatabaseConsole` builds shell commands and
  reads `psql`/`mysql` output as PHP byte strings: decode with `Buffer.from(s, 'latin1')`,
  decide text against hex per cell, and check the result against a PHP oracle fixture
  (`port/oracle/probes/services_scaling_dbconsole.php`).
- **Generate a tool group's definitions from the manifest** (as apps-deploy did): the 28
  Service tools read `mcp/tools/Service/definitions.ts`.
- **PHP's empty array is both `[]` and `{}`**. A state map PHP builds with `$state['down'] = []`
  is a keyed object in TS (`ServiceWatcher`), so `expect($state['down'])->toBe([])` is
  `toEqual({})`.
- **The ORM wraps wheres in parentheses**: PHP's `where "machine_id" = ?` compiles to
  `where ("machine_id" = ? and ...)`. A test that counts queries by SQL text needs the port's
  form.
- **`pestTest` with a list of strings** wants one-element tuples (`[['a'], ['b']]`) for the
  types; the runtime wraps bare values either way, and the labels stay Pest's.
- **`$this->mock(X::class)` for a class resolved through `X.make()`**: subclass it in the test,
  override the mocked methods, and `app.instance(X.phpClass, new Fake())`.
- **A test that switches to self-hosted keeps Cloud's routes in Laravel**: routes are registered
  once at boot, so PHP's dashboard routes still answer on `cloud.serveros.test` and `/up` on the
  bare domain. The port's router follows the edition on every request. Ask the address the
  route answers now (`workspace.url()` after the switch), and say so in a comment.
- **Code that PHP runs with the app's `request()` outside a request** (`app(CreateNewUser)->create`
  in a test): make a `Request`, give it `testSession()`, and run the code inside
  `runScoped(() => { setScoped('request', req); ... })`.

### Lessons from projects, agents and workflows (ui-projects-agents)

- **Fallthrough onto a renderless root drops the class**: when a Vue component's root is a
  wrapper that renders no element (`DropdownMenu` → reka `DropdownMenuRoot`), a `class` the
  caller passes never reaches the DOM. Don't apply it in React either, or the layout shifts
  (`SimpleChain` passes no `mt-1` to `SimpleAddMenu`).
- **Module-level `trans()` constants**: Vue built them at import time. Wrap them in
  `translated(() => ({ ... }))` (`lib/translated.ts`) so they build on first read, in the
  page's language.
- **A shared-ref composable** (`useWorkflowEditor`, read and written by many components) maps
  to an external store: `getState/subscribe/set`, a Provider, and `useEditorState(selector)`
  read through `useSyncExternalStore`. Selectors return stored values or primitives, never a
  new object, and handlers read `getState()` so they never act on a stale render.
- **Fixtures on the Laravel side**: to drive a page whose controller needs data you don't
  have, route the document request and rewrite its `<script data-page="app"
  type="application/json">` with the fixture page (see `serve()` in
  `e2e/specs/ui-projects-agents.spec.ts`). The same fixture then serves both sides.
- **Screenshots of workspace pages**: wait for the layout's loading skeleton
  (`main > .absolute.inset-0.z-10`) to go after `networkidle`, or the shot catches it half faded.

### Lessons from the wave 4 integration

- **A `test.todo` whose blocker lands stays a todo** until someone ports it: nothing flips it
  for you unless the file checks `isNotPorted` itself (AppReleases, Maintenance). After a
  domain lands, grep the todos that name it. Harness tests that use "something not ported" as
  their example (FrameworkCommands' `schedule:run`, Events' unported listener) need a new
  example each time that thing is ported.
- **An empty PHP array is a JSON list**: `[]` on the wire, not `{}`. A prop built as an object
  keyed by name (`WorkspaceIntegrations.props().providers`) must send `[]` when it ends up
  empty, as PHP does (`toBe([])` in Pest catches it).
- **`$this->mock(Foo::class)` of a class the port builds with `new`** (ConsoleLock): spy on
  the prototype (`vi.spyOn(ConsoleLock.prototype, 'isUnlocked').mockReturnValue(true)`) and
  restore in a `finally`.
- **Cache events**: the port's cache fires no `RetrievingKey`. To count reads, spy
  `Repository.prototype.get` and skip repositories over a `MemoizedStore`: Laravel's
  `Cache::memo()` repository has events off, so only the inner store's reads count.
- **e2e and the login throttle** (five a minute, ten in five minutes): a spec that signs in in
  `beforeAll` must wait out a 429's `Retry-After` and try again (ui-settings, ui-observability).
  A spec that renders a page from PHP fixtures must not let the page's own JSON calls reach the
  live app for data only the fixture has: once the route is ported, the real 404 fails the spec.
