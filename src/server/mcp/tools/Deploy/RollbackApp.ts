/** App\Mcp\Tools\Deploy\RollbackApp (rollback_app). */
import { AppVersions } from '@/server/support/Deploys/AppVersions';
import { isRuntimeException } from '@/server/support/Deploys/php';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

const bool = (v: unknown): boolean => !(v === false || v === 0 || v === '0' || v === 'false' || v === null || v === undefined || v === '');

export class RollbackApp extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\RollbackApp';
    protected readonly toolName = 'rollback_app';

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            machine: ['required', Deploys.reference()],
            app: ['required', Deploys.reference()],
            commit: ['required', 'string', 'min:4', 'max:64'],
            with_data: ['sometimes', 'boolean'],
            confirm: ['nullable', 'string', 'max:200'],
            wait: Deploys.waitRules(),
        } as never);
        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);
        const withData = bool(data.with_data ?? false);

        const wanted = String(data.commit).toLowerCase();
        const version = (await AppVersions.for(machine, app)).find((v) => v.commit.startsWith(wanted)) ?? null;
        if (version === null) throw new ToolError(`No kept version of ${app} starts with ${String(data.commit)}. get_app lists the ones it can go back to.`);
        if ((data.confirm ?? null) !== app) {
            throw new ToolError(
                `This switches ${app} on ${machine.name} back to ` +
                    version.commit.slice(0, 7) +
                    (withData ? ', and replaces its data with the snapshot from before the next deploy' : '') +
                    '. Ask the person first, then pass confirm set to “' + app + '” exactly.',
            );
        }

        let job;
        try {
            job = await context.within(() => AppVersions.make().rollback(machine, context.user, app, version.commit, withData));
        } catch (e) {
            if (isRuntimeException(e)) throw new ToolError(`Can’t roll back: ${e.message}`);
            throw e;
        }
        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));

        return {
            app,
            to: version.commit.slice(0, 7),
            withData,
            job: await Present.job(job, 10),
            pageUrl: context.url(`/machines/${machine.id}/services/app:${app}`),
        };
    }
}
