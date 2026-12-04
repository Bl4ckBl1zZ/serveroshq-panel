/** App\Support\Monitors\ProbeResult: one check of a monitor. */
import { mbSubstr } from '../Integrations/php';

export class ProbeResult {
    constructor(
        readonly ok: boolean,
        readonly responseMs: number | null = null,
        readonly statusCode: number | null = null,
        readonly error: string | null = null,
    ) {}

    static fail(error: string, responseMs: number | null = null, statusCode: number | null = null): ProbeResult {
        return new ProbeResult(false, responseMs, statusCode, mbSubstr(error, 0, 300));
    }
}
