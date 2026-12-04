/**
 * Exceptions the models throw. PHP's built-in LogicException / InvalidArgumentException
 * keep their names so error handling and tests can tell them apart.
 */
import type { Workspace } from './Workspace';

export class LogicException extends Error {
    override name = 'LogicException';
}

export class InvalidArgumentException extends Error {
    override name = 'InvalidArgumentException';
}

/**
 * App\Exceptions\MachineLimitReached (the `for()` constructor; selfHostedMessage()
 * needs the translator and is ported with the machines domain).
 */
export class MachineLimitReached extends Error {
    override name = 'MachineLimitReached';

    static for(workspace: Workspace): MachineLimitReached {
        const limit = workspace.machineLimit();
        return new MachineLimitReached(
            limit === 0 ? `Workspace [${workspace.slug}] needs a plan before connecting machines.` : `Workspace [${workspace.slug}] has reached its limit of ${limit} machines.`,
        );
    }
}
