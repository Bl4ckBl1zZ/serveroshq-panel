/**
 * port/manifest/commands.json: the app's artisan commands (name, PHP class, synopsis as
 * `php artisan help` prints it). Data only; console/kernel.ts maps them to modules.
 * The `inspire` closure command (routes/console.php) lives in console/closures.ts.
 */
export interface CommandManifestEntry {
    name: string;
    class: string;
    synopsis: string;
    description: string;
    devOnly?: boolean;
    hidden?: boolean;
}

export const commandManifest: CommandManifestEntry[] = [
    { name: 'admin:grant', class: 'App\\Console\\Commands\\GrantAdmin', synopsis: 'admin:grant [--revoke] [--] <email>', description: 'Let someone open the ServerOS admin pages (or stop them)' },
    { name: 'agents:dispatch', class: 'App\\Console\\Commands\\DispatchAgents', synopsis: 'agents:dispatch', description: 'Start agents waiting for room on their machine, or for a quiet hour' },
    { name: 'apps:autoscale', class: 'App\\Console\\Commands\\AutoscaleApps', synopsis: 'apps:autoscale', description: 'Scale apps with auto-scaling on up or down to the copies their CPU needs, within their limits' },
    { name: 'apps:backfill-installs', class: 'App\\Console\\Commands\\BackfillAppInstalls', synopsis: 'apps:backfill-installs [--dry-run]', description: 'Record which app older installer deploys were, for the admin Stats' },
    { name: 'apps:cloud-cleanup', class: 'App\\Console\\Commands\\CleanUpAppCloud', synopsis: 'apps:cloud-cleanup', description: 'Take down app load balancers whose removal failed, and move cloud workers on, deleting the servers of ones that are done' },
    { name: 'apps:run-schedules', class: 'App\\Console\\Commands\\RunAppSchedules', synopsis: 'apps:run-schedules', description: 'Run the scheduled commands of apps that are due this minute, in their live containers' },
    { name: 'backups:run-due', class: 'App\\Console\\Commands\\RunDueBackups', synopsis: 'backups:run-due', description: 'Back up machines whose daily or weekly backup is due' },
    { name: 'daemon:ca', class: 'App\\Console\\Commands\\DaemonCa', synopsis: 'daemon:ca [--host [HOST]] [--out [OUT]] [--] <action>', description: 'Create the daemon CA or issue a gateway TLS certificate' },
    { name: 'daemon:push-update', class: 'App\\Console\\Commands\\PushDaemonUpdate', synopsis: 'daemon:push-update [--arch [ARCH]]', description: 'Offer the newest stable daemon release to every connected machine that runs an older one, now' },
    { name: 'daemon:release', class: 'App\\Console\\Commands\\RegisterDaemonRelease', synopsis: 'daemon:release [--channel [CHANNEL]] [--] <manifests>...', description: 'Register a signed daemon release so machines update to it' },
    { name: 'daemon:sync-releases', class: 'App\\Console\\Commands\\SyncDaemonReleases', synopsis: 'daemon:sync-releases', description: 'Copy the daemon releases serveros.com offers, so a self-hosted panel\'s machines update too' },
    { name: 'deploy-sources:prune', class: 'App\\Console\\Commands\\PruneDeploySources', synopsis: 'deploy-sources:prune', description: 'Delete uploaded projects past their expiry, and uploads that stopped' },
    { name: 'deploys:release-waiting', class: 'App\\Console\\Commands\\ReleaseWaitingDeploys', synopsis: 'deploys:release-waiting', description: 'Send push deploys that waited for an earlier deploy, once it has finished or gone quiet' },
    { name: 'domains:check', class: 'App\\Console\\Commands\\CheckDomains', synopsis: 'domains:check', description: 'Check workspace domains waiting on DNS and certificates, and that active ones still point here' },
    { name: 'email-domains:recheck', class: 'App\\Console\\Commands\\RecheckEmailDomains', synopsis: 'email-domains:recheck', description: 'Check each verified domain still has its TXT record; unverify those that lost it' },
    { name: 'images:check', class: 'App\\Console\\Commands\\CheckImages', synopsis: 'images:check [--machine [MACHINE]]', description: 'Check containers for newer images and known vulnerabilities in their images' },
    { name: 'imports:tidy', class: 'App\\Console\\Commands\\TidyImports', synopsis: 'imports:tidy', description: 'Fail imports whose read stopped without saying so (dropping what they were read with), and delete imports older than a week' },
    { name: 'install:code', class: 'App\\Console\\Commands\\ShowInstallCode', synopsis: 'install:code [--new] [--plain] [--banner]', description: 'Show the setup code that opens a self-hosted install’s web installer' },
    { name: 'install:owner', class: 'App\\Console\\Commands\\InstallOwner', synopsis: 'install:owner [--email [EMAIL]] [--name [NAME]] [--workspace [WORKSPACE]]', description: 'Set up a self-hosted install without the web installer: its owner and their first workspace, the password read from standard input' },
    { name: 'install:ping', class: 'App\\Console\\Commands\\SendInstallPing', synopsis: 'install:ping [--show]', description: 'Send the anonymous install ping now, or show what it sends' },
    { name: 'integrations:incidents', class: 'App\\Console\\Commands\\SweepIntegrationIncidents', synopsis: 'integrations:incidents', description: 'Open, update and close PagerDuty alerts and Linear issues, and send what failed again' },
    { name: 'integrations:metrics', class: 'App\\Console\\Commands\\PushIntegrationMetrics', synopsis: 'integrations:metrics', description: 'Send each workspace’s machine, service and monitor metrics to the Grafana Cloud (OTLP) endpoints it set up' },
    { name: 'integrations:railway', class: 'App\\Console\\Commands\\SyncRailwayIntegrations', synopsis: 'integrations:railway', description: 'Sync imported Railway services: status, usage and cost' },
    { name: 'logs:backfill-counts', class: 'App\\Console\\Commands\\BackfillLogCounts', synopsis: 'logs:backfill-counts', description: 'Count the stored log lines per minute for the Logs chart' },
    { name: 'logs:flush-buffers', class: 'App\\Console\\Commands\\FlushLogBuffers', synopsis: 'logs:flush-buffers', description: 'Write log lines buffered for unreachable workspace log stores to those stores' },
    { name: 'logs:prune', class: 'App\\Console\\Commands\\PruneLogs', synopsis: 'logs:prune', description: 'Delete service log lines older than each workspace\'s plan keeps them, activity past the plan\'s 90 to 365 days, account events past a year (failed sign-ins past 90 days), staff actions and View as history past two years, machine usage history older than 30 days, service usage readings past a day (thinned to one a minute after an hour), site traffic minutes past two days and hours past 90 days, and spent MCP access' },
    { name: 'logs:roll-up-counts', class: 'App\\Console\\Commands\\RollUpLogCounts', synopsis: 'logs:roll-up-counts', description: 'Sum each finished hour of log line counts, so the Logs chart over days reads hours instead of every minute' },
    { name: 'logs:relevel', class: 'App\\Console\\Commands\\RelevelLogs', synopsis: 'logs:relevel', description: 'Read the level again on journald lines stored as info, now that priority 6 no longer outranks the line' },
    { name: 'machines:watch', class: 'App\\Console\\Commands\\WatchMachines', synopsis: 'machines:watch', description: 'Alert when a server stops reporting or its disk nearly fills' },
    { name: 'maintenance:tick', class: 'App\\Console\\Commands\\MaintenanceTick', synopsis: 'maintenance:tick', description: 'Start planned maintenance on time, move its work along, and finish it' },
    { name: 'monitors:run', class: 'App\\Console\\Commands\\RunMonitors', synopsis: 'monitors:run [--prune]', description: 'Check every uptime monitor that is due' },
    { name: 'moves:tick', class: 'App\\Console\\Commands\\MovesTick', synopsis: 'moves:tick', description: 'Move machine moves on: jobs whose finish was missed, data waiting for the destination, keys to take back' },
    { name: 'panel:backup-decrypt', class: 'App\\Console\\Commands\\PanelBackupDecrypt', synopsis: 'panel:backup-decrypt', description: 'Decrypt a backup of the install with the recovery key on the first line of stdin' },
    { name: 'panel:backup-schedule', class: 'App\\Console\\Commands\\PanelBackupSchedule', synopsis: 'panel:backup-schedule', description: 'Tell the server when to back the install up and how many backups to keep, as chosen in the panel' },
    { name: 'panel:check-health', class: 'App\\Console\\Commands\\CheckPanelHealth', synopsis: 'panel:check-health', description: 'Check the panel’s HTTPS, gateway, tunnel, disk and background processes' },
    { name: 'panel:check-updates', class: 'App\\Console\\Commands\\CheckPanelUpdates', synopsis: 'panel:check-updates', description: 'Check for a newer ServerOS release' },
    { name: 'panel:update-claim', class: 'App\\Console\\Commands\\ClaimPanelUpdate', synopsis: 'panel:update-claim', description: 'Hand the server the update someone asked for in the panel, if there is one' },
    { name: 'panel:update-finished', class: 'App\\Console\\Commands\\FinishPanelUpdate', synopsis: 'panel:update-finished [--failed [FAILED]] [--] <update>', description: 'Record how an update from the panel went, then update the daemon on its workspace’s machines' },
    { name: 'plans:end-grace', class: 'App\\Console\\Commands\\EndPlanGrace', synopsis: 'plans:end-grace', description: 'End plans whose renewal payment still hasn’t gone through once their grace period is over' },
    { name: 'plans:expire-manual', class: 'App\\Console\\Commands\\ExpireManualPlans', synopsis: 'plans:expire-manual', description: 'End plans set by hand from /admin once their end date has passed' },
    { name: 'projects:tick', class: 'App\\Console\\Commands\\ProjectsTick', synopsis: 'projects:tick', description: 'Start waiting data copies and refresh environments on their schedule' },
    { name: 'secrets:check', class: 'App\\Console\\Commands\\CheckSecrets', synopsis: 'secrets:check', description: 'Check whether apps run with the newest version of their OpenBao secrets' },
    { name: 'security:cves', class: 'App\\Console\\Commands\\WatchVulnerabilities', synopsis: 'security:cves [--machine [MACHINE]] [--no-send]', description: 'Check connected machines for known vulnerabilities (CVEs) and tell the workspaces affected' },
    { name: 'ssh-access:end', class: 'App\\Console\\Commands\\EndSshAccess', synopsis: 'ssh-access:end', description: 'Take SSH keys off machines when their access has expired or their person has left the workspace' },
    { name: 'summaries:send', class: 'App\\Console\\Commands\\SendWeeklySummaries', synopsis: 'summaries:send', description: 'Email each workspace’s week to the people who want it' },
    { name: 'traffic:roll-up', class: 'App\\Console\\Commands\\RollUpTraffic', synopsis: 'traffic:roll-up', description: 'Count the sites\' traffic minutes that came in since the last run into their hours, so the 7 and 30 day views stay current' },
    { name: 'updates:check-due', class: 'App\\Console\\Commands\\CheckDueUpdates', synopsis: 'updates:check-due [--limit [LIMIT]]', description: 'Ask online machines what OS updates are waiting, once a day each' },
    { name: 'updates:tick', class: 'App\\Console\\Commands\\TickRollouts', synopsis: 'updates:tick', description: 'Start OS update rollouts on time and move them along, batch by batch' },
    { name: 'user:password', class: 'App\\Console\\Commands\\SetUserPassword', synopsis: 'user:password <email>', description: 'Set someone’s password, read from standard input, and sign them out everywhere' },
    { name: 'view-as:close-stale', class: 'App\\Console\\Commands\\CloseStaleViewAs', synopsis: 'view-as:close-stale', description: 'End "View as" sessions that went quiet for longer than a sign-in lasts, as of when they were last used' },
    { name: 'workflows:tick', class: 'App\\Console\\Commands\\TickWorkflows', synopsis: 'workflows:tick [--prune]', description: 'Start scheduled workflows and move running ones on' },
    { name: 'workspaces:reserved-slugs', class: 'App\\Console\\Commands\\CheckReservedSlugs', synopsis: 'workspaces:reserved-slugs', description: 'List workspaces whose slug is a reserved word, so their dashboard address would clash with a panel page' },
    { name: 'dev:agents', class: 'App\\Console\\Dev\\DevAgents', synopsis: 'dev:agents [--clear] [--] [<workspace>]', description: 'Add or remove demo agent tasks on a local workspace', devOnly: true },
    { name: 'dev:daemon', class: 'App\\Console\\Dev\\DevDaemon', synopsis: 'dev:daemon [--rebuild]', description: 'Build the local daemon release, configure the panel and start the gateway in Docker', devOnly: true },
    { name: 'dev:node', class: 'App\\Console\\Dev\\DevNode', synopsis: 'dev:node [--connect] [--workspace [WORKSPACE]] [--] [<action> [<name>]]', description: 'Start, open, list or remove fresh local test servers', devOnly: true },
];
