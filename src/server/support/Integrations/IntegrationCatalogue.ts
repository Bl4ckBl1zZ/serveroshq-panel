/**
 * App\Support\Integrations\IntegrationCatalogue: the Integrations page's categories and
 * every entry on it, in order.
 */
import { __ as t } from '@/server/laravel/translator';

export interface CatalogueCategory {
    key: string;
    tab: string;
    title: string;
    subtitle: string;
    icon: string;
}

export interface CatalogueEntry {
    key: string;
    name: string;
    category: string;
    logo: string | null;
    initials: string | null;
    description: string;
    tags: string[];
}

export class IntegrationCatalogue {
    static categories(): CatalogueCategory[] {
        return [
            { key: 'developer', tab: t('Developer'), title: t('Developer'), subtitle: t('Code, images and errors'), icon: 'code-fill' },
            { key: 'communication', tab: t('Communication'), title: t('Communication and incidents'), subtitle: t('Alerts, approvals and on-call'), icon: 'user-fill' },
            { key: 'cloud', tab: t('Cloud'), title: t('Cloud providers'), subtitle: t('Make, import and manage servers without leaving ServerOS'), icon: 'machines-fill' },
            { key: 'ai', tab: t('AI and automation'), title: t('AI and automation'), subtitle: t('Your own models, automations and dashboards'), icon: 'sparkle-fill' },
        ];
    }

    static all(): CatalogueEntry[] {
        const entry = (key: string, name: string, category: string, logo: string | null, description: string, tags: string[], initials: string | null = null): CatalogueEntry => ({
            key,
            name,
            category,
            logo,
            initials,
            description,
            tags: tags.map((tag) => t(tag)),
        });

        return [
            entry('github', 'GitHub', 'developer', 'github', t('Deploy repositories, preview environments, deploy checks and automatic redeploys.'), ['Deploys', 'Previews', 'Checks']),
            entry('gitlab', 'GitLab', 'developer', 'gitlab', t('Deploy projects from gitlab.com or your own GitLab, private ones too, and redeploy on every push.'), ['Deploys', 'Webhooks']),
            entry('cloudflare', 'Cloudflare', 'developer', 'cloudflare', t('Points your apps’ domains at their machines and purges the cache after each deploy.'), ['DNS', 'Cache']),
            entry('docker-hub', 'Docker Hub', 'developer', 'docker', t('Deploy your images, private ones too, redeploy when a new one is pushed, and see when an app is behind its tag.'), ['Deploys', 'Images', 'Webhooks']),
            entry('sentry', 'Sentry', 'developer', 'sentry', t('A release for each deploy with its commit, rollbacks marked, and new issues on the Deploys card.'), ['Releases', 'Deploys']),
            entry('openbao', 'OpenBao', 'developer', 'openbao', t('Connect your own OpenBao with an AppRole or a token, and check it can see the mount your secrets are in.'), ['Secrets']),

            entry('slack', 'Slack', 'communication', 'slack', t('Alerts with Check now, Restart and Mute buttons that change to fixed when it’s back, deploys with Roll back, and /serveros in any channel.'), ['Alerts', 'Deploys', 'Commands']),
            entry('discord', 'Discord', 'communication', 'discord', t('Alerts with Check now, Restart and Mute buttons, edited when they’re fixed, deploy notices, and /status, /machine and /checknow in your server.'), ['Alerts', 'Deploys', 'Commands']),
            entry('telegram', 'Telegram', 'communication', 'telegram', t('Alerts in a Telegram chat from your own bot, with buttons to check, restart and mute, and /status, /machine and /checknow from the chat.'), ['Alerts', 'Commands']),
            entry('linear', 'Linear', 'communication', 'linear', t('Opens an issue when something stays broken, comments as it changes and closes it when it’s fixed.'), ['Issues', 'Incidents']),
            entry('pagerduty', 'PagerDuty', 'communication', 'pagerduty', t('Pages whoever is on call when a monitor or machine goes down, and resolves it when it’s back.'), ['Incidents', 'On call']),
            entry('teams', 'Microsoft Teams', 'communication', null, t('Alert and deploy cards in a Teams channel through a Teams workflow, each with a link to it in ServerOS.'), ['Alerts', 'Deploys'], 'MT'),

            entry('hetzner', 'Hetzner', 'cloud', 'hetzner', t('Make, import and resize servers, restart them and take snapshots.'), ['Machines', 'Snapshots']),
            entry('digitalocean', 'DigitalOcean', 'cloud', 'digitalocean', t('Make, import and resize droplets, restart them and take snapshots.'), ['Machines', 'Snapshots']),
            entry('aws', 'AWS', 'cloud', 'aws', t('Make, import and resize EC2 instances in the regions you pick, restart them and take EBS snapshots.'), ['Machines', 'Snapshots']),
            entry('ovhcloud', 'OVHcloud', 'cloud', 'ovhcloud', t('Make, import and resize Public Cloud instances, restart them and take snapshots. Dedicated servers are linked too.'), ['Machines', 'Snapshots']),
            entry('vultr', 'Vultr', 'cloud', 'vultr', t('Make, import and upgrade servers, restart them and take snapshots.'), ['Machines', 'Snapshots']),
            entry('proxmox', 'Proxmox', 'cloud', 'proxmox', t('Clone VMs from your templates with ServerOS on, import and resize them, restart them and take snapshots. Containers are listed read only.'), ['Machines', 'Snapshots']),
            entry('railway', 'Railway', 'cloud', 'railway', t('Import your Railway services, see their status, usage and cost next to your machines, and restart, redeploy or resize them.'), ['Services', 'Usage']),
            entry('tailscale', 'Tailscale', 'cloud', 'tailscale', t('Put machines on your tailnet with a one-off key, see each one’s tailnet address and take them off again.'), ['Network', 'Machines']),
            entry('netbird', 'NetBird', 'cloud', 'netbird', t('Connect a NetBird account and view its peers, addresses, and connection status.'), ['Network', 'Machines']),
            entry('backblaze', 'Backblaze B2', 'cloud', 'backblaze', t('Make a private bucket for your backups with a key that can only write there, and see how much is stored and what it costs.'), ['Backups', 'Storage']),
            entry('r2', 'Cloudflare R2', 'cloud', 'cloudflare', t('Make an R2 bucket for your backups with a key for just that bucket, using your Cloudflare token or a new one.'), ['Backups', 'Storage']),

            entry('anthropic', 'Anthropic', 'ai', 'anthropic', t('Claude for Ask AI, server fixes, machine readmes and Claude Code agents, on your own key, with its token use.'), ['Ask AI', 'Agents', 'Usage']),
            entry('openai', 'OpenAI', 'ai', 'openai', t('GPT models for Ask AI, server fixes, machine readmes and Codex agents, on your own key, with its token use.'), ['Ask AI', 'Agents', 'Usage']),
            entry('openrouter', 'OpenRouter', 'ai', 'openrouter', t('Hundreds of models on one key for Ask AI, server fixes, readmes and OpenCode agents, with its credit left.'), ['Ask AI', 'Agents', 'Usage']),
            entry('ollama', 'Ollama', 'ai', 'ollama', t('Models you host yourself for Ask AI, server fixes, readmes and OpenCode agents.'), ['Ask AI', 'Agents', 'Self-hosted']),
            entry('n8n', 'n8n', 'ai', 'n8n', t('Start n8n workflows from a ServerOS workflow and use their answer, and call the ServerOS API from n8n.'), ['Workflows', 'API']),
            entry('grafana', 'Grafana', 'ai', 'grafana', t('Machine, service and monitor metrics in Grafana Cloud or your own Prometheus, with a dashboard made for you.'), ['Metrics', 'Dashboards']),
        ];
    }
}
