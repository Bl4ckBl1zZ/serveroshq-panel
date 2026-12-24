# Extending the panel from a package

The panel can be extended by npm packages, without the panel knowing about them. The paid features work this way: `@serveroshq/panel-ee` is in the official self-hosted image (`ghcr.io/serveroshq/panel`), where it stays off until a workspace adds a license key. serveros.com adds what only the hosted service needs, like billing and its website, with a package of its own.

The panel never refers to a package. Each one registers itself through the extensions seam (`src/server/support/Extensions`), and everything below works the same for yours.

## How a package plugs in

A package has two entries, one for the server and one for the browser, and the panel imports each from a list:

| List                     | Imported by                                                           | The package's entry does                                                                                     |
| ------------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `src/server/packages.ts` | The web server, the worker, the console and `npm run migrate`, once per process at boot | `onExtensionsBoot((extensions) => ...)` for what's below, and `app.singleton(...)` for the parts it replaces |
| `src/ui/packages.ts`     | `@/ui/extensions`, before any page, layout or component reads it      | `registerPackage(...)` from `@/ui/packageRegistry`: its pages, slot parts and other UI modules               |

```ts
// src/server/packages.ts
import '@serveroshq/acme/server';

// src/ui/packages.ts
import '@serveroshq/acme/ui';
```

The server entry:

```ts
import { onExtensionsBoot, Extensions } from '@/server/support/Extensions/Extensions';
import { app } from '@/server/laravel/container';

onExtensionsBoot((extensions) => {
    extensions.routes(Extensions.WORKSPACE, (r) => r.get('ledger', ledgerHandler).name('workspace.ledger'));
    extensions.addNavItem(/* ... */);
});
app.singleton('billing', () => new LedgerBilling());
```

`onExtensionsBoot` runs on every new Extensions singleton (tests make a fresh one each case), so register there rather than at import time. The server code is built into one module graph (`scripts/build-server.mjs`), so a package's server entry is bundled with it and sees the same models and singletons as the panel.

The UI entry:

```ts
import { registerPackage } from '@/ui/packageRegistry';
import * as Banner from './slots/auth/Login/notices/Banner';

registerPackage('serveroshq/acme', {
    modules: {
        'resources/js/slots/auth/Login/notices/Banner.tsx': Banner,
    },
    pages: {
        'resources/js/pages/workspace/Ledger.tsx': () => import('./pages/workspace/Ledger'),
    },
});
```

Paths are the package's own (`resources/js/...`), so a package keeps the layout it had: pages under `pages/`, slot parts under `slots/{name}/`, and the other kinds below.

## What a workspace may use

Ask the workspace, never the plan: `workspace.hasFeature(Feature.CustomDomains)`, `workspace.limitOf(Limit.Machines)`, `workspace.isActive()`. The `entitlements` binding answers from the plan on serveros.com (`SERVEROS_EDITION=cloud`) and from the edition on a self-hosted install (`SERVEROS_EDITION=self-hosted`).

On a self-hosted install with panel-ee, a workspace's ServerOS Business license adds to the free edition: panel-ee binds its own `entitlements` in front of `SelfHostedEntitlements`, adding the key's features and machine allowance. Keys are signed by serveros.com's license server and checked offline.

## Routes

```ts
extensions.routes(Extensions.WORKSPACE, (r) => {
    r.get('settings/sso', SsoController.show).name('workspace.settings.sso');
});
```

| Slot                    | Loaded                                                 | You get                                                                                                                                       |
| ----------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `Extensions.WORKSPACE`  | Inside the workspace group (`<dashboard host>/{workspace}/...`) | Its middleware (signed in, verified, can view the workspace, SSO, two-factor and so on) and the `{workspace}` binding. Name routes `workspace.*`. |
| `Extensions.SIGN_IN`    | With the panel's own sign-in routes                    | Every host, with the `web` middleware group, ahead of the docs, feedback and workspace hosts (the panel's own `sso/*` use it too).            |
| `Extensions.WEB`        | At the end of the web routes                           | The main domain, with the `web` middleware group.                                                                                             |
| `Extensions.API`        | At the end of the API routes                           | The `api` prefix and middleware group. Add API key authentication yourself for the public API.                                                |
| `Extensions.ADMIN`      | At the end of the admin group                          | Prefix `admin`, names `admin.*`, signed in, verified and `can:viewAdmin`.                                                                     |
| `Extensions.MCP`        | Ahead of the workspace MCP routes                      | The `api` group and MCP CORS, every host (a package's own OAuth metadata, or an MCP server on its own subdomain, like `docs.`).                |
| `Extensions.SUBDOMAINS` | Ahead of everything else                               | The `web` middleware group. For sites on their own subdomain (`r.domain('docs.' + config('app.domain'))`).                                    |

A handler takes the request and the route's parameters and returns a response, like the panel's own controllers in `src/server/http/controllers`.

Workspaces live at `https://<dashboard host>/<slug>/...` (`src/server/support/Workspaces/Dashboard.ts`): `cloud.<APP_DOMAIN>` on serveros.com, `APP_DOMAIN` when self-hosted, or `DASHBOARD_DOMAIN`. Build their links with `route('workspace.*', workspace)` or `workspace.url('/path')`, never from the request's host, so a workspace on its own domain gets links there. A static first path segment of a non-workspace route on the dashboard host has to be in `WorkspaceSlugs.RESERVED` (the reserved slugs test fails otherwise). In the browser, use `workspacePath('/path')` or `onWorkspace()` from `@/ui/lib/workspaceRoute`.

On a workspace's own domain, account pages (profile, security, accepting an invitation) open on our domain instead, so a session there never changes the account. Name a package's account routes the same way:

```ts
extensions.addAccountRoutes(['referrals.apply']);
```

## Pages

A package's pages are React components registered under `pages` (above), named like the panel's own: `resources/js/pages/workspace/settings/Sso.tsx` renders as `workspace/settings/Sso` and gets the same layout a page of that name gets in the panel. The page lookup (`src/ui/pages/resolve.tsx`) asks the packages after the panel; if both have a page, the panel's wins.

Import panel code with `@/ui/...` and the package's own files with relative paths. Tailwind needs to see the package's classes: add an `@source` line for it to `src/ui/styles/app.css`.

## A website

The panel has no website of its own: `/` opens on the dashboard (or on signing in, or on making an install's first account), with or without packages. A package can bring site pages on other paths and subdomains, with their own root view:

- **Its pages and root view:** `extensions.setMarketingSite(new MarketingSite({ rootView: 'marketing', routes: ['docs.*', 'feedback.*'] }))`. Pages on those routes (`routeIs` patterns) render in that root view, the whole document, registered from the UI entry as `rootViews: { marketing: MarketingDocument }`. The error page on the main domain and its `docs.` and `feedback.` subdomains uses it too.
- **Its public files** go in the panel's `public/`. The panel doesn't copy them from a package (the Vue build did). It serves `public/` from disk, so a file added while it runs is served too. The panel answers `/install.sh` and `/robots.txt` from routes unless a file is there.

## Sidebar sections and settings pages

```ts
extensions.addNavItem(new NavItem({
    key: 'ledger', label: 'Ledger', icon: 'credit-card', path: '/ledger',
    group: 'workspace', components: ['workspace/Ledger'], after: 'members',
    visible: (workspace, user) => user !== null && Gate.forUser(user).allows('manageBilling', workspace),
}));

extensions.addSettingsItem(new SettingsItem({
    key: 'sso', label: 'Single sign-on', icon: 'lock', path: '/settings/sso',
    group: 'workspace', component: 'workspace/settings/Sso', keywords: 'saml oidc okta entra',
    visible: (workspace) => workspace.hasFeature(Feature.Sso),
}));
```

`after` names the item it goes after; `before` names one it goes before, which wins when that item shows (Billing uses `after: 'members', before: 'settings'`). In the sidebar, Settings stays last in its group. A page in an item's `components` that isn't one of the top tabs shows the item's label as its breadcrumb.

A settings item goes at the end of its group in the settings sidebar, and its page gets the settings layout (the sidebar, the breadcrumb and a heading with the item's `label` and `description`) wherever its component lives.

Only the items whose `visible` check passes are shared with the page, as the `extensions` prop on workspace pages. Labels are in English and translated when shared. Icons are names from `src/ui/lib/extensionIcons.ts`; add one there if you need it. Sidebar groups are `start`, `servers`, `operations`, `workspace` and `menu`. Settings groups are `workspace`, `machines`, `developers` and `account`.

On a self-hosted install, a settings item with the key `license` is Settings › License. Without one (an install built from source), the panel shows its own there (`CommunityLicense`): it says the install is the community edition and how to switch to the official image. It never shows on serveros.com.

## The admin's sidebar

`src/ui/layouts/AdminLayout.tsx` shows the admin pages the panel serves itself (`AdminPages`: Pulse) and the packages':

```ts
extensions.addAdminNavItem(new AdminNavItem({
    key: 'tickets', label: 'Tickets', icon: 'hammer', path: '/admin/tickets',
    group: 'home', components: ['admin/tickets/*'], badge: 'ticketsUnread',
}));
```

Groups are `home`, `customers`, `growth`, `content`, `platform` and `tools`, in that order; one with nothing in it isn't shown. `components` are the pages it's the current one on, and one ending in `*` matches every page that starts with the rest. `visible` gets the user; without it, anyone who can `viewAdmin` sees it. `badge` names a page prop with a count, which the package shares itself (below). `external: true` is a full page load. `after` and `before` place it next to another item, whichever was added first. Icons are names from `src/ui/lib/adminIcons.ts`; the keys in `src/ui/components/admin/adminNav.ts` get a filled icon instead.

The admin's search (⌘K or /) lists these pages. A package can also share `adminSearch`, the address of an endpoint that answers `?q=` with `{people, workspaces, machines}`, and what it finds shows as you type (the `Found` type in `src/ui/components/admin/AdminSearch.tsx` has the fields). `AdminTable` keeps a list's search in the address as `?q=`.

## Props on every page

```ts
extensions.addSharedProps((req) => ({
    ticketsUnread: req.routeIs('admin.*') ? () => Tickets.unreadFor(req.user<User>()) : 0,
}));
```

They come after the panel's own shared props, so they never move or replace one. Give a function as a value to work it out only when it's sent. When two packages share the same prop, the later one's value is used; if both give functions and the later one's comes to null, the earlier one's stays.

One shared prop the panel reads itself: `workspaceNotice` (`{text, action, href, image?, tone?, newTab?, dismiss?}` or null; `image` is a background URL). When a package sends one, the bar at the top of the workspace shows it with a link out, ahead of any billing notice. `tone` is `brand` (the default, the brand colour) or `calm` (the plain panel colour); `newTab: true` opens the link in a new tab; `dismiss: {key, days}` adds a close button that hides it for that many days, remembered in the browser under `key` (so every workspace on the same address shares it).

## Parts of panel pages

```ts
// Props on the page, merged in where the page is rendered (pagePropsFor).
// The workspace is null on pages outside one, like auth/Login.
extensions.addPageProps('workspace/settings/Members', async (req, workspace) => ({
    scim: workspace && (await Gate.allows('manageMembers', workspace)) ? await ScimSettings.for(workspace) : null,
}));

// Fields on each member of the members list, by user id.
extensions.addMemberProps(async (workspace, userIds) => ({ /* id: { scim: true } */ }));
```

The page shows them through `<ExtensionSlot name="..." parts={slotParts} />` (`src/ui/components/ExtensionSlot.tsx`): every component a package registered under `resources/js/slots/{name}/` renders there, in file name order, with the slot's attributes as props. Slots so far:

| Page                          | Slot                                               | Gets                                                                |
| ----------------------------- | -------------------------------------------------- | ------------------------------------------------------------------- |
| `workspace/settings/Members`  | `workspace/settings/Members/after-invitations`     | `workspaceName`, `roleOptions` (the roles people can be given here) |
| `workspace/settings/Security` | `workspace/settings/Security/after-google-sign-in` | `workspaceName`                                                     |
| `auth/Login`                  | `auth/Login/notices`                               | nothing                                                             |
| `auth/Login`                  | `auth/Login/sign-in-options`                       | `lastUsed`                                                          |

The Connect a machine dialog has `workspace/ConnectMachine/footer`, the welcome steps' connect step (`welcome/Welcome`) has `welcome/Welcome/connect` (under the command and its progress, until a server connects), and the admin layout has `layouts/AdminLayout/main-end` and `layouts/AdminLayout/after-main`. Every workspace page has `layouts/WorkspaceLayout/overlays` (dialogs over the page) and the account menu has `workspace/AccountMenu/items` (gets `row` and `icon`, the classes its own items use). The home page of a workspace with no machines has `workspace/Home/empty` and `workspace/Home/start` (in its start card), the Machines page of one has `workspace/Machines/empty`, and Settings, Appearance ends with `workspace/settings/Appearance/end`. Add a slot to a page, and a `pagePropsFor` call where it's rendered, when a package needs one.

## Middleware

```ts
extensions.addMiddleware(Extensions.WORKSPACE_SIGN_IN, requireWorkspaceSso);
extensions.addMiddleware(Extensions.WORKSPACE, 'require-card-for-trial'); // a name from registerMiddleware()
```

| Slot                           | Runs                                                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `Extensions.WORKSPACE_SIGN_IN` | In the workspace group's sign-in checks, after the Google sign-in check and before two-factor (the panel's SSO requirement). |
| `Extensions.WORKSPACE`         | In the workspace group's middleware, after two-factor and before the visit is recorded.                                      |
| `Extensions.WEB`               | On every request with the `web` group, after the account guard.                                                              |
| `Extensions.WEB_END`           | On every request with the `web` group, last in it.                                                                           |
| `Extensions.PASSWORD_SIGN_IN`  | In the password sign-in steps, before the code prompt. Steps take `(req, next)` like middleware.                             |

## OAuth audiences

The panel's MCP OAuth server issues tokens for a workspace's MCP server (`WorkspaceAudience`). A package with its own MCP server adds an audience, a subclass of `OAuthAudience` (`src/server/support/Mcp/OAuthAudience.ts`):

```ts
extensions.addOAuthAudience(new TicketsAudience());
extensions.keepOnMainDomain(['tickets.mcp']);
```

It says its `key()` (stored with its codes and tokens, so never change it), its `scopes()`, which authorization requests it `claims()`, its `consent()` page and what `approve()` grants. The consent page shows the copy a package registers as `resources/js/oauth/{key}.ts` (an `OAuthAudienceCopy` as its default export). `keepOnMainDomain` names routes whose URLs stay on our domain on a workspace's own domain.

## Signing in, signing up

Extend `SignInHooks` and override what you need, then `extensions.addSignInHooks(new MySignInHooks())`. The panel asks every one: `signInRoutes()`, `refuseSocialSignIn()`, `signedIn()`, `challenged()`, `signingOut()`, `meetsTwoFactor()`, `refuseWorkspace()` (why a sign-in isn't enough for a workspace: asked with the request when an app is connected, and with none when a key or token is used, so say whether its owner could get in at all) and `handoff()` / `receiveHandoff()` (what a session carries to a workspace's own domain). The panel's single sign-on (`src/server/sso`) uses all of them.

Extend `SignUpHooks`, then `extensions.addSignUpHooks(new MySignUpHooks())`. When someone signs up, the panel calls every one's `signedUp()` with the new account, before its first workspace is made, and asks `source()` for a few words on where it came from (the first answer wins).

## More from the seam

| Call                                                     | What it does                                                                                                                   |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `addAuditTarget('ticket', 'App\\Models\\Ticket', label)` | A name for a package's model in the admin audit log. Never change a name once there are rows.                                  |
| `addAccountEvent('ledger.profile', 'Changed your ledger profile')` | How a package's account event reads on Settings › Security, in English (translated when shown).                    |
| `setUpgradeLink(new UpgradeLink('Billing', 'workspace.billing.show'))` | Where every upgrade prompt goes. Workspace pages get it as the `upgrade` prop; with none, those prompts show no link. |
| `setPoweredByLink((workspace) => url)`                   | Where "Powered by ServerOS" on status pages and workflow emails links to.                                                      |
| `offLimitsWhileViewingAs(routes, message)`               | Routes an admin viewing as someone can't use, and what they're told.                                                           |
| `addExceptionRenderer((e, req) => response \| null)`     | Errors on a package's own endpoints, asked before the panel's. Return null for requests that aren't yours.                    |
| `addInstallStat('licensed', () => ...)`                  | A whole number or a yes/no added to the self-hosted install ping (`artisan install:ping --show` shows it).                     |
| `addModelCasts('App\\Models\\Workspace', { ledger_synced_at: 'datetime' })` | Casts for a package's columns on any of the panel's models; the model's own win.                             |
| `addToolGuard((tool, context) => reason \| null)`        | Turns an MCP tool call down, with the reason.                                                                                  |
| `addHeadTag((page) => html \| null)`                     | A tag in the page's `<head>`.                                                                                                  |

## Parts a package replaces

The panel binds a default for each of these, which a package replaces with `app.singleton(key, factory)` from its server entry:

| Key            | Interface                                                    | Default                    |
| -------------- | ------------------------------------------------------------ | -------------------------- |
| `entitlements` | What a workspace may use (above)                             | By plan, or by edition     |
| `billing`      | Whether a subscription pays for the plan, its currency and summary | Nothing is billed     |
| `prices`       | What a plan and an AI tool call pack cost, in minor units    | No prices (left out)       |
| `trialCards`   | Whether a new trial has to add a card first                  | Never                      |
| `docsSource`   | Docs pages for Ask AI's prompt                               | No docs                    |
| `agentHosting` | Where hosted agents run                                      | None                       |

The interfaces are in `src/server/support/Extensions` and `src/server/models/seams.ts`.

## Events

Listen with `Event.listen(DeployQueued, async (event) => { ... })` from the server entry:

| Event (`src/server/events`) | When                                                                                                            |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `DeployQueued`              | A deploy was handed to a machine's daemon, with the domains it asked for. Listeners run before the call returns. |
| `WorkspaceCreated`          | A workspace was made for its owner. Listeners run before it's returned.                                         |
| `EmailUnsubscribed`         | Someone asked to stop getting email at an address (the address normalised).                                    |
| `MachinesSwapped`           | A move of a whole machine swapped the hardware two machine rows describe: each now has the other's daemon, address and provider. Listeners run in the transaction that swaps them, so a package's own links to the hardware (a cloud server) follow it. |

## Load balancer drivers

A package can register its own load balancer driver for scaled apps (such as a managed partner load balancer) without the panel knowing about it:

```ts
onExtensionsBoot((extensions) => {
    extensions.addLoadBalancerDriver(new MyLoadBalancerDriver());
});
```

Extend `LoadBalancerDriver` (`src/server/support/Deploys/LoadBalancing/LoadBalancerDriver.ts`) and give it its key, name, description, `available()`, `sync()` and `remove()`. It appears alongside the built-in drivers on every app's Scaling tab.

## Setup profiles

A setup profile is something a new cloud server installs on its first start, after ServerOS. The panel ships none. A package adds one, and `create_cloud_server` (`POST /api/v1/cloud-servers`) takes it as `setup`:

```ts
import { SetupField } from '@/server/support/Servers/SetupField';
import { SetupProfile } from '@/server/support/Servers/SetupProfile';

onExtensionsBoot((extensions) => {
    extensions.addSetupProfile(
        new SetupProfile({
            key: 'my-agent',
            label: 'My agent',
            description: 'Installs my agent and signs it in.',
            fields: [new SetupField('token', 'The agent’s one-time token.', ['regex:/^agt_[a-z0-9]{32}$/D'])],
            lines: (values) => [`curl -fsSL https://example.com/agent.sh | bash -s -- --token ${values.token}`],
        }),
    );
});
```

- `lines` gives shell lines, which cloud-init runs as root in the script that installed ServerOS, so a failed line stops the rest.
- Each value is checked with its field's rules, and refused if it has a line break or another control character. `lines` gets the values already quoted for the shell: put them in as they are, never inside quotes of your own. An optional field that was left out isn't there.
- The panel doesn't keep the values. They're in the server's user data at its provider, which programs on the server can read, so ask for tokens that work once.

`list_setup_profiles` (`GET /api/v1/setup-profiles`) shows every workspace the profiles and their fields.

## Migrations, config, commands, schedule and strings

What a Laravel package did with `loadMigrationsFrom`, `mergeConfigFrom`, `commands`, `callAfterResolving(Schedule::class, ...)` and `loadJsonTranslationsFrom`, it does from its boot callback. Pass values, not paths: the server is bundled, so import the files.

```ts
import de from '../lang/de.json';
import { createLedgers } from './migrations/2027_06_01_000000_create_ledgers';

onExtensionsBoot((extensions) => {
    extensions.addMigrations({ '2027_06_01_000000_create_ledgers': createLedgers });
    extensions.mergeConfig('ledger', { currency: 'EUR' });
    extensions.fillConfig({ 'mail.support.address': 'help@acme.test' });
    extensions.addCommands([{ signature: 'ledger:sync {--dry}', description: 'Sync the ledger', handle: async (cmd) => 0 }]);
    extensions.addSchedule((schedule) => schedule.command('ledger:sync').everyFiveMinutes().withoutOverlapping());
    extensions.addJsonTranslations({ de });
});
```

| Call                                  | What it does                                                                                                                                                                                                                                       |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `addMigrations({ name: { up, down } })` | Migrations named `YYYY_MM_DD_HHMMSS_what_it_does`, each with `up(db)` and `down(db)` on a Kysely connection. `npm run migrate` and `artisan migrate` run them after the baseline, in name order with the panel's own, as one batch in Laravel's `migrations` table. One that already ran under Laravel is not run again. `migrate:rollback` takes the last batch back with their `down()`. Keep them working on SQLite, PostgreSQL and MySQL. |
| `mergeConfig(key, values)`            | Defaults under the panel's config at `key`, one level deep: the panel's values win.                                                                                                                                                                |
| `fillConfig({ 'dot.key': value })`    | Fills neutral config the environment left empty (`mail.support.address`, `services.seline.token`, `daemon.install_script`, who runs the install in `serveros.brand.*`).                                                                             |
| `addCommands([module])`               | Console commands, shaped like the panel's (`signature`, `description`, `handle(cmd)`). A panel command with the same name wins.                                                                                                                     |
| `addSchedule((schedule) => ...)`      | Scheduler entries after the panel's. The worker runs them with the same overlap and one-server locks.                                                                                                                                              |
| `addJsonTranslations({ de: lines })`  | Lines for `__()` on the server. The panel's line wins when both have a key.                                                                                                                                                                        |

For the browser, register the same lines with the UI entry, so `trans()` has them too. The panel's line wins here as well, and only locales the panel has a file for are read:

```ts
registerPackage('serveroshq/acme', {
    translations: { de: () => import('../lang/de.json') },
});
```

## Installing a package

Add it to `package.json` like any other dependency, and add its entries to `src/server/packages.ts` and `src/ui/packages.ts`. A package in a private registry needs npm to have a token that can read it: in `~/.npmrc` on your machine, and as the `npmrc` build secret for the self-hosted image (`docker/self-hosted/Dockerfile`). `package-lock.json` pins the version, so nothing changes where the panel runs until the lock does.

## Developing a package

Clone it next to the panel and link it, so edits show straight away:

```sh
npm install ../your-package
```

`npm ci` puts the locked copy back.
