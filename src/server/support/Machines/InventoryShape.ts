/**
 * App\Support\Machines\InventoryShape (app/Support/Machines/InventoryShape.php).
 *
 * An inventory report as the daemon's protocol says it is, whatever the machine sent. A
 * machine is its owner's, so its report is theirs to write: text where a list belongs, or a
 * list where text does, must never reach the code that reads inventories, least of all the
 * jobs that go through every workspace's machines in one run.
 *
 *   const inventory = InventoryShape.clean(payload);   // null when it isn't an inventory at all
 */
import { intval, strval } from '@/server/laravel/php';
import { isNumeric } from '@/server/laravel/validation/support';

type Bag = Record<string, unknown>;

/** PHP's is_array() for decoded JSON: a list or an object. */
const isArray = (value: unknown): value is Bag | unknown[] => typeof value === 'object' && value !== null;

/** array_slice($values, 0, $max): the first values, in order. */
const first = (values: Bag | unknown[], max: number): unknown[] => Object.values(values).slice(0, max);

/** is_scalar(): text, a number or a yes/no. */
const isScalar = (value: unknown): boolean => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

export class InventoryShape {
    static readonly phpClass = 'App\\Support\\Machines\\InventoryShape';

    private static readonly MAX_SERVICES = 5000;

    private static readonly MAX_ROWS = 5000;

    private static readonly MAX_DETAILS = 200;

    private static readonly SERVICE_LISTS = ['config_paths', 'capabilities'];

    private static readonly SERVICE_TEXT = ['key', 'name', 'kind', 'manager', 'status', 'version', 'working_dir', 'user', 'exec', 'data_dir', 'origin'];

    private static readonly VERDICTS = ['allow', 'limit', 'deny', 'reject'];

    private static readonly EXPOSURES = ['open', 'restricted', 'blocked', 'docker', 'unknown'];

    /** The report as the protocol has it, or null when it isn't an inventory at all. */
    static clean(payload: Bag): Bag | null {
        if (!isArray(payload.services ?? null) || !isArray(payload.listeners ?? null)) {
            return null;
        }

        const services: Bag[] = [];
        for (const service of first(payload.services as Bag, InventoryShape.MAX_SERVICES)) {
            const kept = isArray(service) ? InventoryShape.service(service as Bag) : null;
            if (kept !== null) services.push(kept);
        }

        const clean: Bag = {};
        for (const number of ['scanned_at', 'duration_ms']) {
            if (isNumeric(payload[number] ?? null)) {
                clean[number] = Math.max(0, intval(payload[number]));
            }
        }
        clean.complete = (payload.complete ?? false) === true;
        clean.services = services;
        clean.listeners = InventoryShape.rows(payload.listeners, ['port', 'pid']);
        for (const [field, numbers] of [['certificates', ['not_after']], ['scheduled', []], ['unknown', ['port', 'pid']]] as [string, string[]][]) {
            if (Object.prototype.hasOwnProperty.call(payload, field)) {
                clean[field] = InventoryShape.rows(payload[field], numbers, field === 'certificates' ? ['names'] : []);
            }
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'warnings')) {
            clean.warnings = InventoryShape.texts(payload.warnings);
        }
        const firewall = InventoryShape.firewall(payload.firewall);
        if (firewall !== null) {
            clean.firewall = firewall;
        }

        return clean;
    }

    /**
     * What the firewall lets in, as the protocol says it is, or null when it isn't a firewall
     * report. It comes in every scan and in the result of a change to a rule.
     */
    static firewall(report: unknown): Bag | null {
        if (!isArray(report)) return null;
        const sent = report as Bag;
        if (typeof sent.backend !== 'string') return null;

        const rules: Bag[] = [];
        for (const row of isArray(sent.rules) ? first(sent.rules, InventoryShape.MAX_ROWS) : []) {
            const rule = isArray(row) ? (row as Bag) : {};
            if (!InventoryShape.VERDICTS.includes(rule.verdict as string)) continue;
            rules.push({
                verdict: rule.verdict,
                ports: InventoryShape.ranges(rule.ports),
                proto: InventoryShape.text(rule.proto),
                source: InventoryShape.text(rule.source),
                ipv6: rule.ipv6 === true,
                managed: rule.managed === true,
                opaque: rule.opaque === true,
                text: InventoryShape.text(rule.text) ?? '',
            });
        }

        const ports: Bag[] = [];
        for (const row of isArray(sent.ports) ? first(sent.ports, InventoryShape.MAX_ROWS) : []) {
            const port = isArray(row) ? (row as Bag) : {};
            if (!isNumeric(port.port ?? null) || typeof port.proto !== 'string') continue;
            ports.push({
                port: intval(port.port),
                proto: port.proto,
                exposure: InventoryShape.EXPOSURES.includes(port.exposure as string) ? port.exposure : 'unknown',
                because: InventoryShape.text(port.because),
            });
        }

        return {
            backend: sent.backend,
            installed: sent.installed === true,
            active: sent.active === true,
            default_incoming: InventoryShape.VERDICTS.includes(sent.default_incoming as string) ? sent.default_incoming : null,
            rules,
            ports,
            unreadable: isNumeric(sent.unreadable ?? null) ? Math.max(0, intval(sent.unreadable)) : 0,
            notes: InventoryShape.texts(sent.notes),
        };
    }

    private static service(service: Bag): Bag | null {
        if (typeof service.key !== 'string' || service.key === '' || typeof service.name !== 'string') {
            return null;
        }

        const clean: Bag = {};
        for (const [field, value] of Object.entries(service)) {
            if (InventoryShape.SERVICE_TEXT.includes(field)) clean[field] = typeof value === 'string' ? value : null;
            else if (field === 'ports') clean[field] = InventoryShape.numbers(value);
            else if (InventoryShape.SERVICE_LISTS.includes(field)) clean[field] = InventoryShape.texts(value);
            else if (field === 'details') clean[field] = InventoryShape.details(value);
            else if (field === 'confidence') clean[field] = isNumeric(value) ? intval(value) : 0;
            else if (isArray(value)) clean[field] = InventoryShape.texts(value);
            else if (isScalar(value)) clean[field] = value;
            else clean[field] = null;
        }
        clean.ports ??= [];
        clean.details ??= {};

        return clean;
    }

    /** Text by name, as the protocol has it. A number or a yes/no becomes text; anything else isn't a detail. */
    private static details(details: unknown): Record<string, string> {
        const clean: Record<string, string> = {};
        for (const [name, value] of isArray(details) ? Object.entries(details).slice(0, InventoryShape.MAX_DETAILS) : []) {
            if (typeof value === 'string') {
                clean[name] = value;
            } else if (typeof value === 'number') {
                clean[name] = strval(value);
            } else if (typeof value === 'boolean') {
                clean[name] = value ? 'true' : 'false';
            }
        }

        return clean;
    }

    /**
     * Rows of plain fields: text, numbers, yes/no or nothing, and a list of text only where the
     * protocol has one. `numbers` are whole numbers, `lists` lists of text.
     */
    private static rows(rows: unknown, numbers: string[], lists: string[] = []): Bag[] {
        const clean: Bag[] = [];
        for (const row of isArray(rows) ? first(rows, InventoryShape.MAX_ROWS) : []) {
            if (!isArray(row)) continue;
            const kept: Bag = {};
            for (const [field, value] of Object.entries(row)) {
                if (numbers.includes(field)) kept[field] = isNumeric(value) ? intval(value) : null;
                else if (lists.includes(field)) kept[field] = InventoryShape.texts(value);
                else if (isScalar(value)) kept[field] = value;
                else kept[field] = null;
            }
            clean.push(kept);
        }

        return clean;
    }

    /** Port ranges; one with no end is the one port. */
    private static ranges(ranges: unknown): { start: number; end: number }[] {
        const clean: { start: number; end: number }[] = [];
        for (const row of isArray(ranges) ? first(ranges, InventoryShape.MAX_ROWS) : []) {
            const range = isArray(row) ? (row as Bag) : {};
            if (!isNumeric(range.start ?? null)) continue;
            const start = intval(range.start);
            clean.push({ start, end: isNumeric(range.end ?? null) ? intval(range.end) : start });
        }

        return clean;
    }

    private static text(value: unknown): string | null {
        return typeof value === 'string' ? value : null;
    }

    private static texts(values: unknown): string[] {
        return (isArray(values) ? Object.values(values) : []).filter((value): value is string => typeof value === 'string');
    }

    private static numbers(values: unknown): number[] {
        return (isArray(values) ? Object.values(values) : []).filter((value) => isNumeric(value)).map((value) => intval(value));
    }
}
