/**
 * App\Support\Deploys\SettingNames (app/Support/Deploys/SettingNames.php).
 *
 * An app's settings are for the app's own container. A few names mean something to every
 * program that starts with them set, the machine's own tools included: the loader (LD_PRELOAD
 * and the rest of LD_*), the C library's lookup paths, the system bus address and the shell's
 * start-up file. Those are never saved as settings and never sent to a machine, whatever an
 * older deploy still holds.
 *
 * Names a container's own runtime reads (NODE_OPTIONS, PYTHONPATH, RUBYOPT, PATH and the like)
 * are settings like any other.
 *
 *   SettingNames.refused('LD_PRELOAD')   // true
 *   SettingNames.strip(job)              // the job without those names in env or build.args
 */
type Bag = Record<string, unknown>;

const REFUSED = /^(LD_.*|GCONV_PATH|GLIBC_TUNABLES|MALLOC_TRACE|LOCPATH|NLSPATH|HOSTALIASES|RES_OPTIONS|LOCALDOMAIN|RESOLV_HOST_CONF|TZDIR|GETCONF_DIR|NIS_PATH|DBUS_.*|SYSTEMD_.*|BASH_ENV|BASHOPTS|SHELLOPTS|PS4|IFS)$/;

const isRecord = (value: unknown): value is Bag => typeof value === 'object' && value !== null && !Array.isArray(value);

export class SettingNames {
    static readonly phpClass = 'App\\Support\\Deploys\\SettingNames';

    static refused(name: unknown): boolean {
        // PCRE's `$` also matches before a final newline.
        return typeof name === 'string' && REFUSED.test(name.endsWith('\n') ? name.slice(0, -1) : name);
    }

    static reason(name: string): string {
        return `${name} can’t be an app setting: it changes how every program started with it runs, not only your app. If the app needs it, set it in the Dockerfile.`;
    }

    /** The first name that can't be a setting, or null. */
    static firstRefused(names: Iterable<unknown>): string | null {
        for (const name of names) {
            if (SettingNames.refused(name)) return name as string;
        }

        return null;
    }

    /** A job as it goes to a machine: the same, without those names in its settings or its build's. */
    static strip(job: Bag): Bag {
        job = { ...job };
        if (job.env !== undefined && job.env !== null) {
            job.env = SettingNames.without(job.env);
        }
        if (isRecord(job.build) && job.build.args !== undefined && job.build.args !== null) {
            // Kept even when empty: a build with no args list reads as one from before build settings.
            const args = SettingNames.without(job.build.args);
            job.build = { ...job.build, args: Array.isArray(args) && args.length === 0 ? {} : args };
        }

        return job;
    }

    private static without(map: unknown): unknown {
        if (Array.isArray(map)) return [...map];
        if (!isRecord(map)) return map;

        return Object.fromEntries(Object.entries(map).filter(([name]) => !SettingNames.refused(name)));
    }
}
