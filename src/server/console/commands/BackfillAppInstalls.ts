/**
 * app/Console/Commands/BackfillAppInstalls.php: `apps:backfill-installs {--dry-run}`. Records
 * which app older installer deploys were, for the admin Stats: a stack by the commit its files
 * hash to (or its images, when only one template has them), an app by its template's Dockerfile.
 */
import { createHash } from 'node:crypto';
import { Command, type CommandContext } from '@/server/console/Command';
import { AppInstall } from '@/server/models/AppInstall';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { phpJsonEncode } from '@/server/support/Deploys/php';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';

type Bag = Record<string, unknown>;

export const signature = 'apps:backfill-installs {--dry-run : Count what it would add, add nothing}';

export const description = 'Record which app older installer deploys were, for the admin Stats';

/** The images a Compose file runs, without tags, sorted and joined. */
function images(compose: string): string {
    const names = [...compose.matchAll(/^\s*image:\s*["']?([^\s"'@]+)/gm)].map((m) => m[1].replace(/:[^/:]+$/, ''));
    const unique = [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    return unique.join(',');
}

export async function handle(cmd: CommandContext): Promise<number> {
    const dryRun = Boolean(cmd.option('dry-run'));
    const byCommit: Record<string, string> = {};
    const byImages: Record<string, string[]> = {};
    const byDockerfile: Record<string, string[]> = {};
    for (const template of ServiceTemplateCatalog.make().all().values()) {
        if (template.isApp()) {
            if (template.dockerfile !== null) (byDockerfile[template.dockerfile] ??= []).push(template.slug);
        } else {
            byCommit[createHash('sha1').update(`${template.slug}\n${phpJsonEncode(template.files)}`).digest('hex')] = template.slug;
            (byImages[images(template.files['compose.yaml'] ?? '')] ??= []).push(template.slug);
        }
    }

    const known = new Set((await AppInstall.query().whereNotNull('daemon_job_id').pluck('daemon_job_id')) as string[]);
    const seen = new Set<string>();
    let added = 0;

    const jobs = await DaemonJob.query().where('kind', 'deploy').with('machine').orderBy('created_at').orderBy('id').get();
    for (const job of jobs) {
        const command = (job.command ?? {}) as Bag;
        const payload = command.job;
        if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) continue;
        const spec = payload as Bag;

        let slug: string | null;
        if ((spec.compose_file ?? null) !== null) {
            const files = (spec.files ?? {}) as Bag;
            const found = images(String(files['compose.yaml'] ?? ''));
            slug = byCommit[String(spec.commit ?? '')] ?? (found !== '' && (byImages[found] ?? []).length === 1 ? byImages[found][0] : null);
        } else {
            const candidates = byDockerfile[String(spec.dockerfile ?? '')] ?? [];
            slug = candidates.length === 1 ? candidates[0] : null;
        }
        if (slug === null) continue;

        const key = `${job.machine_id}/${job.service}`;
        if (seen.has(key)) continue;
        seen.add(key);

        if (known.has(job.id)) continue;

        if (!dryRun) {
            await AppInstall.query().create({
                workspace_id: (job.getRelation('machine') as Machine).workspace_id,
                machine_id: job.machine_id,
                user_id: job.user_id,
                daemon_job_id: job.id,
                template: slug,
                source: 'backfill',
                created_at: job.created_at,
            });
        }
        added++;
    }

    cmd.info((dryRun ? 'Would add ' : 'Added ') + added + ' installs.');

    return Command.SUCCESS;
}
