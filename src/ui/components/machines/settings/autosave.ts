/**
 * The autosave the machine settings trays share (MachineDetails, StatusPageSettings).
 *
 * Vue mutated the form and called save() after `await nextTick()`, reading
 * `form.isDirty` and `form.processing` there. In React those are the previous
 * render's values right after setData, so this keeps the latest data, the saved
 * snapshot and the in-flight flag in refs; save() reads those. useForm's submit
 * reads its own data ref, which setData updates at once, so a save straight after
 * a change sends the change.
 */
import { useRef } from 'react';
import { useForm } from '@/ui/lib/inertia';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useAutosaveForm<T extends Record<string, any>>(initial: T) {
    const form = useForm<T>(initial);
    const data = useRef<T>(initial);
    const saved = useRef(JSON.stringify(initial));
    const inFlight = useRef(false);
    const queued = useRef(false);

    function set(next: T): void {
        data.current = next;
        form.setData(next);
    }

    function setField<K extends keyof T>(key: K, value: T[K]): void {
        set({ ...data.current, [key]: value });
    }

    /** Vue's form.isDirty against the last saved data. */
    function dirty(): boolean {
        return JSON.stringify(data.current) !== saved.current;
    }

    /** form.defaults(sent) after a save. */
    function markSaved(sent: T): void {
        saved.current = JSON.stringify(sent);
        form.setDefaults(sent);
    }

    return { form, dataRef: data, set, setField, dirty, markSaved, inFlightRef: inFlight, queuedRef: queued };
}
