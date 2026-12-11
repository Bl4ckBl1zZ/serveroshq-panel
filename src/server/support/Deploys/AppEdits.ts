/**
 * App\Support\Deploys\AppEdits (app/Support/Deploys/AppEdits.php): changes to an app's setup,
 * worked out on its latest spec: its build settings, or its settings and their switches. Each
 * gives the spec to deploy and what changed; the dashboard, MCP and the API share it.
 */
import { ValidationException } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppSettings } from '@/server/support/Projects/AppSettings';
import { AppDeploys } from './AppDeploys';
import { BuildSettings } from './BuildSettings';
import { EnvFile } from './EnvFile';
import { pregMatch } from './php';
import { SettingNames } from './SettingNames';

type Bag = Record<string, unknown>;

export interface AppEdit {
    spec: Bag;
    changed: string[];
}

export const AppEdits = {
    /** $data is validated against BuildSettings::rules(). */
    async build(machine: Machine, app: string, spec: Bag, data: Bag, prefix = ''): Promise<AppEdit> {
        const isNew = DaemonJobQueue.canDeployBuild(machine);
        const current = BuildSettings.fromSpec(spec);
        const next = current.with(data);
        const image = AppDeploys.isImage(spec);
        if (image !== (next.method === BuildSettings.IMAGE)) {
            throw ValidationException.withMessages({
                [prefix + 'method']: [
                    image
                        ? 'This app runs a prebuilt image, so there’s no code to build. Deploy the repository as a new app instead.'
                        : 'An app built from code can’t switch to a prebuilt image. Deploy the image as a new app instead.',
                ],
            });
        }
        await next.check(machine, prefix, !image);
        // Refused here, as a mistake in the form, rather than when the
        // deploy it starts reaches the queue.
        if (DaemonJobQueue.hasReadOnlyVolume(next.volumes)) {
            const reason = DaemonJobQueue.featureRefusal(machine, 'read_only_volumes');
            if (reason !== null) throw ValidationException.withMessages({ [`${prefix}volumes`]: reason });
        }
        if (next.method === BuildSettings.COMPOSE && next.port === null && !sameValue(spec.domains ?? [], [])) {
            throw ValidationException.withMessages({ [prefix + 'port']: ['Give the port your Compose file publishes, so the domain has somewhere to send visitors.'] });
        }

        const before = current.toArray();
        const after = next.toArray();
        delete after.variables;
        const changed = Object.keys(after).filter((key) => !sameValue(before[key], after[key]));
        if (changed.length === 0) return { spec, changed: [] };

        const edited = next.applyValues(next.apply(spec, isNew), AppEdits.ownValues(spec, current), isNew, hasPort(spec));
        if (!image) edited.commit = await AppDeploys.liveCommit(machine, app, spec);

        return { spec: edited, changed };
    },

    /**
     * $set adds or changes settings by name, $remove takes them off, $flags says where each goes
     * ("build", "runtime" or "both"); $replace also removes what $set leaves out.
     */
    async env(machine: Machine, app: string, spec: Bag, set: Record<string, string>, remove: string[], flags: Bag | unknown[] = [], replace = false): Promise<AppEdit> {
        const current = BuildSettings.fromSpec(spec);
        const values = AppEdits.ownValues(spec, current);
        const managed = await AppSettings.managedNames(machine, app);
        if (replace) {
            const dropped = Object.keys(values).filter((name) => !Object.hasOwn(set, name) && !Object.hasOwn(managed, name) && name !== 'PORT' && name !== 'DOCKER_BRIDGE');
            remove = [...new Set([...remove, ...dropped])];
        }

        for (const name of [...Object.keys(set), ...remove]) {
            if (!pregMatch(EnvFile.NAME_PATTERN, name)) {
                throw ValidationException.withMessages({ set: [`${name} isn’t a setting name: use letters, digits and underscores, not starting with a digit.`] });
            }
            if (Object.hasOwn(set, name) && set[name] !== null && set[name] !== undefined && SettingNames.refused(name)) {
                throw ValidationException.withMessages({ set: [SettingNames.reason(name)] });
            }
            if (Object.hasOwn(managed, name)) {
                throw ValidationException.withMessages({ set: [`${name} comes from the connection to ${managed[name]}. Disconnect it to change it yourself.`] });
            }
        }
        // A secret reference outside the paths its OpenBao account allows is refused here, and again as it's deployed.
        const { SecretReferences } = await import('@/server/support/Integrations/OpenBao/SecretReferences');
        const reason = await SecretReferences.refusal(await machine.related<Workspace>('workspace'), set);
        if (reason !== null) throw ValidationException.withMessages({ set: [reason] });
        const both = Object.keys(set).filter((name) => remove.includes(name));
        if (both.length > 0) throw ValidationException.withMessages({ remove: [`${both.join(', ')} can’t be both changed and removed.`] });

        const next: Record<string, string> = { ...values, ...set };
        for (const name of remove) delete next[name];
        const settings = current.withFlags(flags, Object.keys(next));
        await settings.check(machine);

        const changed = [
            ...new Set([
                ...Object.entries(set)
                    .filter(([name, value]) => (Object.hasOwn(values, name) ? values[name] : null) !== value)
                    .map(([name]) => name),
                ...remove.filter((name) => Object.hasOwn(values, name)),
                ...Object.entries(settings.flags)
                    .filter(([name, f]) => Object.hasOwn(current.flags, name) && !sameValue(current.flags[name], f))
                    .map(([name]) => name),
            ]),
        ];
        if (changed.length === 0) return { spec, changed: [] };

        const isNew = DaemonJobQueue.canDeployBuild(machine);
        const edited = settings.applyValues(settings.apply(spec, isNew), next, isNew, hasPort(spec));
        if (!AppDeploys.isImage(spec)) edited.commit = await AppDeploys.liveCommit(machine, app, spec);

        return { spec: edited, changed };
    },

    /**
     * The settings' values a spec holds that are the person's own, not the ones ServerOS adds as
     * it deploys (PORT, and HOST for Railpack).
     */
    ownValues(spec: Bag, settings: BuildSettings): Record<string, string> {
        const values = BuildSettings.valuesOf(spec);
        delete values.PORT;
        if (settings.method === BuildSettings.RAILPACK && values.HOST === '0.0.0.0') delete values.HOST;

        return values;
    },
};

function hasPort(spec: Bag): boolean {
    return 'PORT' in BuildSettings.valuesOf(spec);
}

/** PHP's !== on decoded JSON values: same type and value, arrays and maps compared in order. */
function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) {
        // An empty PHP array is both a list and a map.
        const aEmpty = Array.isArray(a) ? a.length === 0 : Object.keys(a).length === 0;
        const bEmpty = Array.isArray(b) ? b.length === 0 : Object.keys(b).length === 0;
        return aEmpty && bEmpty;
    }
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (let i = 0; i < ka.length; i++) {
        if (ka[i] !== kb[i]) return false;
        if (!sameValue((a as Bag)[ka[i]], (b as Bag)[kb[i]])) return false;
    }

    return true;
}
