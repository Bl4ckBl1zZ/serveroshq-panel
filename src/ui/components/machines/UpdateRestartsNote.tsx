/** resources/js/components/machines/UpdateRestartsNote.vue */
import { trans } from '@/ui/lib/i18n';
import { listUnits, type MayRestart } from '@/ui/lib/updateRestarts';

export default function UpdateRestartsNote({ restarts }: { restarts: MayRestart[] }) {
    // Only what's running now: a stopped service has nothing to interrupt.
    const running = restarts.filter((r) => r.running);
    const certain = running.filter((r) => r.certain).map((r) => r.unit);
    const maybe = running.filter((r) => !r.certain).map((r) => r.unit);
    const callouts = running
        .filter((r) => r.kind !== null)
        .map((r) => ({
            unit: r.unit,
            text:
                r.kind === 'database'
                    ? trans(':unit is a database. Its connections drop while it restarts.', { unit: r.unit })
                    : r.kind === 'containers'
                      ? trans('Restarting :unit restarts every container it runs.', { unit: r.unit })
                      : trans(':unit is SSH. Open sessions may drop.', { unit: r.unit }),
        }));
    const and = trans('and');

    if (!running.length) return null;

    return (
        <div className="flex flex-col gap-1 rounded-[10px] border border-(--ds-border) px-3.5 py-3 text-[13px]/5">
            {certain.length ? <p className="font-medium">{trans('This will restart :units.', { units: listUnits(certain, and) })}</p> : null}
            {maybe.length ? (
                <p className={certain.length ? 'text-(--ds-text-muted)' : 'font-medium'}>
                    {certain.length
                        ? trans('It may also restart :units.', { units: listUnits(maybe, and) })
                        : trans('This may restart :units.', { units: listUnits(maybe, and) })}
                </p>
            ) : null}
            {callouts.map((callout) => (
                <p key={callout.unit} className="text-(--ds-amber)">
                    {callout.text}
                </p>
            ))}
        </div>
    );
}
