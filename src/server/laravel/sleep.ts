/**
 * The Sleep facade (Illuminate\Support\Sleep), bound in the container as `sleep`: the Http
 * client's retry backoff, Proxmox's task wait and the workflow runner sleep through it.
 *
 *   await Sleep.for(1).second();
 *   await Sleep.for(500).milliseconds();
 *   await Sleep.usleep(250_000);
 *
 *   Sleep.fake();                      // tests: nothing waits, every sleep is recorded
 *   Sleep.assertSleptTimes(3);
 *   Sleep.assertSequence([1000, 1000]); // milliseconds
 *   Sleep.assertNeverSlept();
 */
import { AssertionError } from 'node:assert';
import { app, facade } from './container';

export class PendingSleep {
    constructor(
        private readonly service: SleepService,
        private readonly amount: number,
    ) {}

    private wait(ms: number): Promise<void> {
        return this.service.usleep(Math.round(ms * 1000));
    }

    milliseconds(): Promise<void> {
        return this.wait(this.amount);
    }
    millisecond(): Promise<void> {
        return this.milliseconds();
    }
    seconds(): Promise<void> {
        return this.wait(this.amount * 1000);
    }
    second(): Promise<void> {
        return this.seconds();
    }
    minutes(): Promise<void> {
        return this.wait(this.amount * 60_000);
    }
    minute(): Promise<void> {
        return this.minutes();
    }
    microseconds(): Promise<void> {
        return this.service.usleep(this.amount);
    }
}

export class SleepService {
    /** Milliseconds of each sleep while faked; null when real. */
    protected recorded: number[] | null = null;

    for(amount: number): PendingSleep {
        return new PendingSleep(this, amount);
    }

    async usleep(microseconds: number): Promise<void> {
        const ms = Math.max(0, microseconds) / 1000;
        if (this.recorded) {
            this.recorded.push(ms);
            return;
        }
        if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
    }

    sleep(seconds: number): Promise<void> {
        return this.usleep(seconds * 1_000_000);
    }

    /** Sleep::fake(): sleeps return at once and are recorded. */
    fake(): this {
        const fake = new SleepService();
        fake.recorded = [];
        app.instance('sleep', fake);
        return fake as this;
    }

    private sleeps(): number[] {
        if (!this.recorded) throw new Error('Sleep is not faked: call Sleep.fake() first.');
        return this.recorded;
    }

    assertSleptTimes(times: number): void {
        const n = this.sleeps().length;
        if (n !== times) throw new AssertionError({ message: `Expected [${times}] sleeps but found [${n}].` });
    }

    assertNeverSlept(): void {
        this.assertSleptTimes(0);
    }

    assertSequence(milliseconds: number[]): void {
        const got = this.sleeps();
        if (got.length !== milliseconds.length || got.some((ms, i) => ms !== milliseconds[i])) {
            throw new AssertionError({ message: `Expected sleeps of [${milliseconds.join(', ')}] ms but found [${got.join(', ')}] ms.` });
        }
    }
}

export const Sleep = facade('sleep', () => new SleepService());
