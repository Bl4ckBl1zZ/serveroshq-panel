/**
 * App\Jobs\MoveImport (app/Jobs/MoveImport.php): moves an import's ready services onto its
 * machine, as the person who started it. Each service takes a request or two (its branch, its
 * deploy), so one run moves what fits in about a minute and queues the next run for the rest. One
 * move at a time per import: it holds the import's lock from when it's started until its last run
 * ends, so a second Move meanwhile is told it's already moving rather than queued to do nothing.
 *
 * Whether it may deploy Compose apps is decided by who asked, and kept for every run after: a
 * Compose file can control the machine, so an MCP key that can't run commands doesn't move one,
 * even one that's only ready later.
 */
import { Cache, type Lock } from '@/server/laravel/cache';
import { Log } from '@/server/log';
import { ToolError } from '@/server/mcp/ToolError';
import { Import } from '@/server/models/Import';
import { User } from '@/server/models/User';
import { Job } from '@/server/queue/Job';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DokployMove } from '@/server/support/Imports/Dokploy/DokployMove';
import { mbSubstr } from '@/server/support/Integrations/php';

export class MoveImport extends Job {
    static override phpClass = 'App\\Jobs\\MoveImport';

    /** How long one run moves services for, inside the job's timeout. */
    static readonly SECONDS = 50;

    /** How long a queued run holds the lock for before it starts: long enough for a busy queue. */
    private static readonly QUEUED_SECONDS = 300;

    override tries: number | null = 1;

    override timeout: number | null = 80;

    /** @param owner the lock this run was queued with, which it takes over */
    constructor(
        public importId: number,
        public userId: number,
        public compose = false,
        public owner: string | null = null,
    ) {
        super();
    }

    /** Queues a move of the import, holding its lock: false, and nothing queued, when a move of it is already running or queued. */
    static async start(record: Import, user: User, compose: boolean): Promise<boolean> {
        const lock = MoveImport.lock(record.id, MoveImport.QUEUED_SECONDS);
        if (!(await lock.get())) {
            return false;
        }
        // Why the last move stopped is old news once another starts.
        if (record.error_field === Import.MOVE_FAILED) {
            await record.forceFill({ error: null, error_field: null }).save();
        }
        await MoveImport.dispatch(record.id, user.id, compose, lock.owner());

        return true;
    }

    /** Whether a move of the import is queued or running, before or between its services' deploys. */
    static underway(record: Import): Promise<boolean> {
        return MoveImport.lock(record.id, 0).isLocked();
    }

    override async handle(): Promise<void> {
        // The lock it was queued with is let go, and taken again for as long as a run lasts.
        if (this.owner !== null) {
            await MoveImport.lock(this.importId, 0, this.owner).release();
        }
        const record = await Import.query().find(this.importId);
        const user = await User.query().find(this.userId);
        if (record === null || user === null) {
            return;
        }

        const lock = MoveImport.lock(record.id, (this.timeout ?? 80) + 10);
        if (!(await lock.get())) {
            return;
        }
        let more = false;
        try {
            more = (await DokployMove.make().run(record, user, Date.now() / 1000 + MoveImport.SECONDS, this.compose)).more;
        } catch (e) {
            // PHP's \RuntimeException, which a ToolError is.
            if (!(e instanceof RuntimeException || e instanceof ToolError)) throw e;
            Log.warning('Moving an import failed', { import: record.id, error: e.message });
            // Kept on the import, so the page and get_import say why nothing (more) moved: the machine went offline, say.
            await Import.query()
                .whereKey(record.id)
                .where('status', Import.READY)
                .update({ error: mbSubstr(e.message, 0, 1000), error_field: Import.MOVE_FAILED });
        } finally {
            await lock.release();
        }
        if (more) {
            await MoveImport.start(record, user, this.compose);
        }
    }

    private static lock(record: number, seconds: number, owner: string | null = null): Lock {
        return Cache.lock(`import-move:${record}`, seconds, owner);
    }
}
