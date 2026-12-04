/**
 * App\Support\Integrations\Servers\ServerRules: how a provider's servers behave, where
 * providers differ (see the PHP class for each rule).
 */
export interface ServerRulesInput {
    resizeNeedsPowerOff: boolean;
    resizeDisk?: string;
    resizeDown?: boolean;
    gracefulRestart?: boolean;
    snapshotsPerServer?: boolean;
    sizing?: string;
    powerCycleSteps?: boolean;
    stopChangesIp?: boolean;
    rootPassword?: boolean;
}

export class ServerRules {
    /** The disk can grow with the new type, or stay as it is so the server can move to a smaller type later. */
    static readonly DISK_OPTIONAL = 'optional';
    /** The disk always moves to the new type's size. */
    static readonly DISK_ALWAYS = 'always';
    /** The disk isn't part of the type and stays as it is (AWS's EBS volumes). */
    static readonly DISK_KEPT = 'kept';
    /** Servers are made and resized by picking one of the provider's types. */
    static readonly SIZING_TYPES = 'types';
    /** Cores, memory and disk are picked by hand (SizesFreely). */
    static readonly SIZING_CUSTOM = 'custom';

    readonly resizeNeedsPowerOff: boolean;
    readonly resizeDisk: string;
    readonly resizeDown: boolean;
    readonly gracefulRestart: boolean;
    readonly snapshotsPerServer: boolean;
    readonly sizing: string;
    readonly powerCycleSteps: boolean;
    readonly stopChangesIp: boolean;
    readonly rootPassword: boolean;

    constructor(input: ServerRulesInput) {
        this.resizeNeedsPowerOff = input.resizeNeedsPowerOff;
        this.resizeDisk = input.resizeDisk ?? ServerRules.DISK_OPTIONAL;
        this.resizeDown = input.resizeDown ?? true;
        this.gracefulRestart = input.gracefulRestart ?? true;
        this.snapshotsPerServer = input.snapshotsPerServer ?? true;
        this.sizing = input.sizing ?? ServerRules.SIZING_TYPES;
        this.powerCycleSteps = input.powerCycleSteps ?? false;
        this.stopChangesIp = input.stopChangesIp ?? false;
        this.rootPassword = input.rootPassword ?? true;
    }

    toArray(): Record<string, unknown> {
        return {
            powerOff: this.resizeNeedsPowerOff,
            disk: this.resizeDisk,
            down: this.resizeDown,
            gracefulRestart: this.gracefulRestart,
            snapshotsPerServer: this.snapshotsPerServer,
            sizing: this.sizing,
            powerCycleSteps: this.powerCycleSteps,
            stopChangesIp: this.stopChangesIp,
            rootPassword: this.rootPassword,
        };
    }
}
