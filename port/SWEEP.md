# Browser sweep: Next port against the Laravel original

Every page route of `port/manifest/pages.json` (66 pages; `Dashboard` has no route), every tab and the
main dialogs, visited as the user each page is for, in light and dark, on Next (`next start`, production
build) and on the Laravel oracle right after it. Written by `node --import tsx e2e/sweep/report.ts` from
`port/screenshots/sweep/<edition>/results.json`; the side-by-side images (Next | Laravel | diff) are next to it.

How to run it again: `next/e2e/specs/sweep.spec.ts` (header). The data is `next/e2e/sweepData.ts` plus
`next/e2e/observabilityData.ts` on top of `npm run seed` and `e2e/fixtures.ts`. The oracle does not get its
data from a PHP seeder: it serves a copy of the same SQLite file (same schema, same `APP_KEY`), and the
spec writes the sweep rows into both files with one clock, so both apps show the same rows to the second.

Diff is the share of pixels that differ over the full page (the shorter page padded), light / dark / dialog.
Status: **ok** (same page and text, under 0.5% of pixels apart; the largest left is 0.15%, font antialiasing), **fixed** (the sweep found a bug here, fixed and covered),
**different** (still differs, with why).

## Self-hosted edition

109 visits: 105 ok, 4 fixed, 0 different.

| Visit | Page | As | Diff | Status | Notes |
|---|---|---|---|---|---|
| auth-login | `auth/Login` | guest | 0.00% / 0.00% | ok |  |
| auth-register | `auth/Register` | guest | 0.00% / 0.00% | ok |  |
| auth-forgot-password | `auth/ForgotPassword` | guest | 0.00% / 0.00% | ok |  |
| auth-reset-password | `auth/ResetPassword` | guest | 0.00% / 0.00% | ok |  |
| auth-accept-invitation | `auth/AcceptInvitation` | invitee | 0.15% / 0.15% | ok |  |
| auth-two-factor-challenge | `auth/TwoFactorChallenge` | twoFactor | 0.00% / 0.00% | ok |  |
| auth-verify-email | `auth/VerifyEmail` | unverified | 0.00% / 0.00% | ok |  |
| auth-join-requested | `auth/JoinRequested` | joiner | 0.00% / 0.00% | ok |  |
| auth-google-sign-in-required | `auth/GoogleSignInRequired` | google | 0.00% / 0.00% | ok |  |
| auth-confirm-password | `auth/ConfirmPassword` | owner | 0.00% / 0.00% | ok |  |
| auth-oauth-authorize | `auth/OAuthAuthorize` | owner | 0.02% / 0.02% | ok |  |
| auth-oauth-authorize-problem | `auth/OAuthAuthorize` | owner | 0.00% / 0.00% | ok |  |
| install | `install/Install` | guest | 0.00% / 0.00% | ok |  |
| errors-404 | `errors/Error` | owner | 0.00% / 0.00% | ok |  |
| errors-404-machine | `errors/Error` | owner | 0.00% / 0.00% | ok |  |
| errors-other-workspace | `errors/Error` | owner | 0.00% / 0.00% | ok |  |
| errors-other-workspace-machine | `errors/Error` | staff | 0.00% / 0.00% | ok |  |
| status-show | `status/Show` | guest | 0.00% / 0.00% | ok |  |
| status-embed | `status/Embed` | guest | 0.00% / 0.00% | ok |  |
| themes-show | `themes/Show` | owner | 0.00% / 0.00% | ok |  |
| settings-profile | `settings/Profile` | owner | 0.00% / 0.00% | ok |  |
| settings-appearance | `settings/Appearance` | owner | 0.00% / 0.00% | ok |  |
| settings-security | `settings/Security` | owner | 0.05% / 0.05% | fixed | the sign-in was missing from the account’s activity (finding 1) |
| workspaces-index | `workspaces/Index` | owner | 0.02% / 0.02% | ok |  |
| workspaces-index-staff | `workspaces/Index` | staff | 0.09% / 0.09% | ok |  |
| welcome | `welcome/Welcome` | newbie | 0.00% / 0.00% | ok |  |
| home | `workspace/Home` | owner | 0.00% / 0.00% | ok |  |
| home-member | `workspace/Home` | member | 0.00% / 0.00% | ok |  |
| setup-guide | `workspace/SetupGuide` | owner | 0.00% / 0.00% | ok |  |
| help | `workspace/Help` | owner | 0.00% / 0.00% | ok |  |
| activity | `workspace/Activity` | owner | 0.00% / 0.00% | ok |  |
| machines | `workspace/Machines` | owner | 0.00% / 0.00% / 0.07% | ok |  |
| machines-member | `workspace/Machines` | member | 0.00% / 0.00% | ok |  |
| machine-show | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-overview | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-readme | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-services | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-system-updates | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-backups | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-firewall | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-access | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-terminal | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-scheduled | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-usage | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-ports | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-files | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-specs | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-deployments | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-offline | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-maintenance | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-pending | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-member | `workspace/MachineShow` | member | 0.00% / 0.00% | ok |  |
| machine-settings | `workspace/MachineSettings` | owner | 0.00% / 0.00% | ok |  |
| machine-settings-status | `workspace/MachineSettings` | owner | 0.00% / 0.00% | ok |  |
| ssh-access-approval | `workspace/SshAccessApproval` | owner | 0.00% / 0.00% | ok |  |
| services | `workspace/Services` | owner | 0.00% / 0.00% | ok |  |
| service-show | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-overview | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-deploys | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-settings | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-scaling | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-traffic | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-logs | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-console | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-files | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-database | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-details | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| projects | `workspace/Projects` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| project-show | `workspace/ProjectShow` | owner | 0.00% / 0.00% | ok |  |
| code | `workspace/code/WorkspaceCode` | owner | 0.00% / 0.00% | ok |  |
| code-setup | `workspace/code/SetUpCode` | owner | 0.00% / 0.00% | ok |  |
| code-changes | `workspace/code/ReviewChanges` | owner | 0.00% / 0.00% | ok |  |
| agent-task-show | `workspace/AgentTaskShow` | owner | 0.00% / 0.00% | fixed | the agent’s answer was missing (finding 3) |
| agents | `workspace/Agents` | owner | 0.00% / 0.00% | ok |  |
| workflows | `workspace/Workflows` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| workflow-editor | `workspace/WorkflowEditor` | owner | 0.00% / 0.00% | ok |  |
| monitors | `workspace/Monitors` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| monitor-show | `workspace/MonitorShow` | owner | 0.00% / 0.00% | ok |  |
| monitor-show-down | `workspace/MonitorShow` | owner | 0.00% / 0.00% | ok |  |
| logs | `workspace/Logs` | owner | 0.00% / 0.00% | ok |  |
| updates | `workspace/Updates` | owner | 0.00% / 0.00% | ok |  |
| fixes | `workspace/Fixes` | owner | 0.00% / 0.00% | ok |  |
| fixes-selected | `workspace/Fixes` | owner | 0.00% / 0.00% | ok |  |
| backups | `workspace/Backups` | owner | 0.00% / 0.00% | ok |  |
| backups-machines | `workspace/Backups` | owner | 0.00% / 0.00% | ok |  |
| backups-destinations | `workspace/Backups` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| backups-history | `workspace/Backups` | owner | 0.00% / 0.00% | ok |  |
| import-show | `workspace/ImportShow` | owner | 0.00% / 0.00% | ok |  |
| integrations | `workspace/Integrations` | owner | 0.00% / 0.00% | ok |  |
| integration-show-slack | `workspace/IntegrationShow` | owner | 0.00% / 0.00% | ok |  |
| integration-show-hetzner | `workspace/IntegrationShow` | owner | 0.00% / 0.00% | fixed | the turned-down account stayed Connected, and New server was missing (findings 2 and 4) |
| slack-link | `workspace/SlackLink` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-general | `workspace/settings/General` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-profile | `workspace/settings/Profile` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-appearance | `workspace/settings/Appearance` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-members | `workspace/settings/Members` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-members-admin | `workspace/settings/Members` | admin | 0.00% / 0.00% | ok |  |
| ws-settings-members-member | `workspace/settings/Members` | member | 0.00% / 0.00% | ok |  |
| ws-settings-security | `workspace/settings/Security` | owner | 0.04% / 0.03% | fixed | the sign-in was missing from the account’s activity (finding 1) |
| ws-settings-api | `workspace/settings/Api` | owner | 0.01% / 0.01% / 0.00% | ok |  |
| ws-settings-mcp | `workspace/settings/Mcp` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-tags | `workspace/settings/Tags` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| ws-settings-machine-policies | `workspace/settings/MachinePolicies` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| ws-settings-status-page | `workspace/settings/StatusPage` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-log-storage | `workspace/settings/LogStorage` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-domains | `workspace/settings/Domains` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-theme | `workspace/settings/Theme` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-github-app | `workspace/settings/GitHubApp` | owner | 0.11% / 0.11% | ok |  |
| ws-settings-license | `workspace/settings/CommunityLicense` | owner | 0.00% / 0.00% | ok |  |

## Cloud edition

108 visits: 104 ok, 4 fixed, 0 different.

| Visit | Page | As | Diff | Status | Notes |
|---|---|---|---|---|---|
| auth-login | `auth/Login` | guest | 0.00% / 0.00% | ok |  |
| auth-register | `auth/Register` | guest | 0.00% / 0.00% | ok |  |
| auth-forgot-password | `auth/ForgotPassword` | guest | 0.00% / 0.00% | ok |  |
| auth-reset-password | `auth/ResetPassword` | guest | 0.00% / 0.00% | ok |  |
| auth-accept-invitation | `auth/AcceptInvitation` | invitee | 0.00% / 0.01% | ok |  |
| auth-two-factor-challenge | `auth/TwoFactorChallenge` | twoFactor | 0.00% / 0.00% | ok |  |
| auth-verify-email | `auth/VerifyEmail` | unverified | 0.00% / 0.00% | ok |  |
| auth-join-requested | `auth/JoinRequested` | joiner | 0.00% / 0.00% | ok |  |
| auth-google-sign-in-required | `auth/GoogleSignInRequired` | google | 0.00% / 0.00% | ok |  |
| auth-confirm-password | `auth/ConfirmPassword` | owner | 0.00% / 0.00% | ok |  |
| auth-oauth-authorize | `auth/OAuthAuthorize` | owner | 0.00% / 0.00% | ok |  |
| auth-oauth-authorize-problem | `auth/OAuthAuthorize` | owner | 0.00% / 0.00% | ok |  |
| errors-404 | `errors/Error` | owner | 0.00% / 0.00% | ok |  |
| errors-404-machine | `errors/Error` | owner | 0.00% / 0.00% | ok |  |
| errors-other-workspace | `errors/Error` | owner | 0.00% / 0.00% | ok |  |
| errors-other-workspace-machine | `errors/Error` | staff | 0.00% / 0.00% | ok |  |
| status-show | `status/Show` | guest | 0.00% / 0.00% | ok |  |
| status-embed | `status/Embed` | guest | 0.00% / 0.00% | ok |  |
| themes-show | `themes/Show` | owner | 0.00% / 0.00% | ok |  |
| settings-profile | `settings/Profile` | owner | 0.00% / 0.00% | ok |  |
| settings-appearance | `settings/Appearance` | owner | 0.00% / 0.00% | ok |  |
| settings-security | `settings/Security` | owner | 0.05% / 0.05% | fixed | the sign-in was missing from the account’s activity (finding 1) |
| workspaces-index | `workspaces/Index` | owner | 0.00% / 0.00% | ok |  |
| workspaces-index-staff | `workspaces/Index` | staff | 0.01% / 0.01% | ok |  |
| welcome | `welcome/Welcome` | newbie | 0.00% / 0.00% | ok |  |
| home | `workspace/Home` | owner | 0.00% / 0.00% | ok |  |
| home-member | `workspace/Home` | member | 0.00% / 0.00% | ok |  |
| setup-guide | `workspace/SetupGuide` | owner | 0.00% / 0.00% | ok |  |
| help | `workspace/Help` | owner | 0.00% / 0.00% | ok |  |
| activity | `workspace/Activity` | owner | 0.00% / 0.00% | ok |  |
| machines | `workspace/Machines` | owner | 0.00% / 0.00% / 0.07% | ok |  |
| machines-member | `workspace/Machines` | member | 0.00% / 0.00% | ok |  |
| machine-show | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-overview | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-readme | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-services | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-system-updates | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-backups | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-firewall | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-access | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-terminal | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-scheduled | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-usage | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-ports | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-files | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-specs | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-deployments | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-offline | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-maintenance | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-pending | `workspace/MachineShow` | owner | 0.00% / 0.00% | ok |  |
| machine-show-member | `workspace/MachineShow` | member | 0.00% / 0.00% | ok |  |
| machine-settings | `workspace/MachineSettings` | owner | 0.01% / 0.01% | ok |  |
| machine-settings-status | `workspace/MachineSettings` | owner | 0.00% / 0.00% | ok |  |
| ssh-access-approval | `workspace/SshAccessApproval` | owner | 0.00% / 0.00% | ok |  |
| services | `workspace/Services` | owner | 0.00% / 0.00% | ok |  |
| service-show | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-overview | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-deploys | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-settings | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-scaling | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-traffic | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-logs | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-console | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-files | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-database | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| service-show-details | `workspace/ServiceShow` | owner | 0.00% / 0.00% | ok |  |
| projects | `workspace/Projects` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| project-show | `workspace/ProjectShow` | owner | 0.00% / 0.00% | ok |  |
| code | `workspace/code/WorkspaceCode` | owner | 0.00% / 0.00% | ok |  |
| code-setup | `workspace/code/SetUpCode` | owner | 0.00% / 0.00% | ok |  |
| code-changes | `workspace/code/ReviewChanges` | owner | 0.00% / 0.00% | ok |  |
| agent-task-show | `workspace/AgentTaskShow` | owner | 0.00% / 0.00% | fixed | the agent’s answer was missing (finding 3) |
| agents | `workspace/Agents` | owner | 0.00% / 0.00% | ok |  |
| workflows | `workspace/Workflows` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| workflow-editor | `workspace/WorkflowEditor` | owner | 0.00% / 0.00% | ok |  |
| monitors | `workspace/Monitors` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| monitor-show | `workspace/MonitorShow` | owner | 0.00% / 0.00% | ok |  |
| monitor-show-down | `workspace/MonitorShow` | owner | 0.00% / 0.00% | ok |  |
| logs | `workspace/Logs` | owner | 0.00% / 0.00% | ok |  |
| updates | `workspace/Updates` | owner | 0.00% / 0.00% | ok |  |
| fixes | `workspace/Fixes` | owner | 0.00% / 0.00% | ok |  |
| fixes-selected | `workspace/Fixes` | owner | 0.00% / 0.00% | ok |  |
| backups | `workspace/Backups` | owner | 0.00% / 0.00% | ok |  |
| backups-machines | `workspace/Backups` | owner | 0.00% / 0.00% | ok |  |
| backups-destinations | `workspace/Backups` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| backups-history | `workspace/Backups` | owner | 0.00% / 0.00% | ok |  |
| import-show | `workspace/ImportShow` | owner | 0.00% / 0.00% | ok |  |
| integrations | `workspace/Integrations` | owner | 0.00% / 0.00% | ok |  |
| integration-show-slack | `workspace/IntegrationShow` | owner | 0.00% / 0.00% | ok |  |
| integration-show-hetzner | `workspace/IntegrationShow` | owner | 0.00% / 0.00% | fixed | the turned-down account stayed Connected, and New server was missing (findings 2 and 4) |
| slack-link | `workspace/SlackLink` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-general | `workspace/settings/General` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-profile | `workspace/settings/Profile` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-appearance | `workspace/settings/Appearance` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-members | `workspace/settings/Members` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-members-admin | `workspace/settings/Members` | admin | 0.00% / 0.00% | ok |  |
| ws-settings-members-member | `workspace/settings/Members` | member | 0.00% / 0.00% | ok |  |
| ws-settings-security | `workspace/settings/Security` | owner | 0.04% / 0.03% | fixed | the sign-in was missing from the account’s activity (finding 1) |
| ws-settings-api | `workspace/settings/Api` | owner | 0.01% / 0.01% / 0.00% | ok |  |
| ws-settings-mcp | `workspace/settings/Mcp` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-tags | `workspace/settings/Tags` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| ws-settings-machine-policies | `workspace/settings/MachinePolicies` | owner | 0.00% / 0.00% / 0.00% | ok |  |
| ws-settings-status-page | `workspace/settings/StatusPage` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-log-storage | `workspace/settings/LogStorage` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-domains | `workspace/settings/Domains` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-theme | `workspace/settings/Theme` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-github-app-cloud | `errors/Error` | owner | 0.00% / 0.00% | ok |  |
| ws-settings-license-cloud | `errors/Error` | owner | 0.00% / 0.00% | ok |  |

## What the sweep found

Bugs on Next, all fixed:

1. **Sign-ins recorded nothing, and the language picked while signed out was lost** (production build
   only). `next build` gives each route bundle (the proxy that renders pages, `/dispatch`) its own
   copy of `src/server`, while the container, the Event facade and the auth event dispatcher live on
   `globalThis`. The listeners one copy registered ran inside requests another copy served: their
   `scoped('request')` read the other copy's AsyncLocalStorage (null), and `event.user instanceof
   User` compared two copies of the class. Laravel writes a `signin` account event (shown on
   settings/Security) and keeps the `locale` cookie on the account; Next did neither.
   Fixed in `src/server/context.ts` (one request store per process, on `globalThis`), the other
   AsyncLocalStorage stores (`db/index.ts`, `db/connections.ts`, `support/DaemonJobQueue.ts`,
   `support/Deploys/AppNodes.ts`, `support/Pulse/Pulse.ts`) and `orm/Model.ts`
   (`Symbol.hasInstance`: a model of the same PHP class from another copy counts).
   Covered by `next/tests/Unit/Framework/BundleCopies.test.ts` (a second copy of the modules) and the
   sweep's write flow "signing in keeps the language picked while signed out", which also checks the
   account event.
2. **An integration account whose token the provider turns down stayed "Connected"** (production
   build only). The account page's server list (a deferred prop) gets the error from the provider,
   which lives in the shared container and can be another copy's; `CloudServers::sync` checked
   `instanceof IntegrationFailed` against its own copy, missed, and never ran `failed()`. Laravel
   marks the account failing with the error. Fixed in
   `src/server/support/Integrations/IntegrationFailed.ts` (`Symbol.hasInstance` by PHP class) and
   `Servers/CloudServers.ts` (a static import). Covered by `BundleCopies.test.ts` and the sweep's
   write flow "an account page whose token the provider turns down marks the account failing".
   `next/tests/Feature/Sweep/IntegrationShowServers.test.ts` checks the same behaviour in Vitest,
   where there is one copy of the code: it passed before the fix too, so it is behaviour coverage,
   not the regression test.
3. **A coding agent's answer was missing on the task page** (`workspace/AgentTaskShow`).
   `renderMarkdown` needs the DOM (DOMPurify) and returns `''` on the server; React keeps the server
   HTML of a `dangerouslySetInnerHTML` element on hydration, so the summary never appeared. Fixed in
   `src/ui/pages/workspace/AgentTaskShow.tsx` (rendered once mounted). Covered by the sweep's visit
   `agent-task-show` (it checks the summary text).
4. **"New server" was missing on an integration account page loaded in full** (production build
   only). `Capability` cases are objects compared with `===`; the provider in the shared container
   listed its copy's cases, the page render asked with its own, and `can(CreateServers)` said no.
   An Inertia visit went to the copy that had registered the providers, so only a full page load
   showed it. Fixed in `src/server/support/Integrations/Capability.ts` (one set of cases per process,
   on `globalThis`). Covered by `BundleCopies.test.ts` and the sweep's visit
   `integration-show-hetzner` (its text must match Laravel's).

Both apps answer the same way where the seed first guessed wrong (refusals are 403, not 404; a
member may read settings/API). The Laravel app answers 500 on a machine policy whose `applies_to`
rules lack `field` (`MachinePolicy.php:125`); Next shows the page. The seed writes valid rules, so
neither shows it.
Both refuse to save a fleet status page that lists machine monitors (the form takes workspace
monitors only), which is what `e2e/observabilityData.ts` seeds; the status page flow clears that
list first and puts it back after.

## Write flows (Next only)

Each creates, changes and deletes through the UI and checks the database and the page: tags
(create, rename, delete), a project (create, delete), an API key (make, revoke), an invitation (send,
revoke), a machine policy (create, delete), a monitor (add, delete), the account name (change, keep,
change back), a machine name, the workspace name, the status page title (saved on cloud; on
self-hosted without a license the save is refused with Laravel's message and nothing changes), a workflow from scratch
(create, delete), the Hetzner account check, and the locale on sign-in. Pages with no write flow in
the sweep (their writes need a daemon, a provider or a paid package to answer): machine tabs
(services, files, terminal, firewall, updates, backups), service tabs, backups, fixes, agents,
integrations, imports, Slack link, SSH approval, code pages, security settings, domains, theme,
log storage, GitHub app, license, MCP, welcome, install, the auth pages.

## How it ran

- Next: `next build` (into `.next-sweep`) and `next start`; Laravel: PHP's server in the oracle
  container (`port/oracle/run.sh` image), each on its own copy of one SQLite file. Self-hosted on
  3451/3452, cloud on 3453/3454 (`DASHBOARD_DOMAIN=localhost`), the installer on an empty migrated
  database on 3455/3456. Both with `SERVEROS_AGENTS=true`, `DAEMON_INSTALL_READY=true` and no AI
  key. The online machines are touched before every visit, so they stay online.
- Users: the owner (test@example.com), a workspace admin, a member, a member with a custom role, a
  site admin (staff), an unverified user, a user waiting on a join request, an invited user, a new
  user before the welcome steps, a member of a workspace that asks for Google sign-in, and a
  user with two-factor sign-in (all from `e2e/sweepData.ts`).
- In `npm run e2e` (no oracle, the shared e2e server) the sweep runs the same visits on Next
  only. That server has neither `SERVEROS_AGENTS` nor `DAEMON_INSTALL_READY`, so the agents
  pages are checked for the 404 they answer then and the connect dialog's 503 is allowed (Laravel
  answers the same). Next's requests for the assistant's model list (rate limited to 30 a minute
  per user) are held to 24 a minute, and the sweep waits the window out at the end, so the specs
  after it are not refused.
- Pixel diffs are over the whole page: the viewport grows to the scrolling container's height (up
  to 4000 px) before the shot. The text of both pages is compared too, with ports, client
  addresses, clock readings and running durations ("for 34 minutes") taken out; any line only one app shows fails the visit.
