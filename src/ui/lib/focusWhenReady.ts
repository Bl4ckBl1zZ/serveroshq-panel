/**
 * resources/js/lib/focusWhenReady.ts: focus a component once `delay` ms have passed since
 * request() and it has mounted, whichever is later. A lazily loaded component can still be on
 * its way when the delay ends; then it is focused as soon as it arrives.
 *
 *   const [focus] = useState(() => focusWhenReady(220));
 *   <Panel ref={focus.ref} />     // more than one component can share it: the first to be there is focused
 *   focus.request(); focus.cancel();
 */
type Focusable = { focus: () => void };

export function focusWhenReady(delay: number): { ref: (component: Focusable | null) => () => void; request: () => void; cancel: () => void } {
    const mounted = new Set<Focusable>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The delay has passed and nothing was there to focus.
    let late = false;

    function cancel(): void {
        clearTimeout(timer);
        late = false;
    }

    return {
        ref(component) {
            if (component) {
                mounted.add(component);

                if (late) {
                    late = false;
                    component.focus();
                }
            }

            return () => {
                if (component) mounted.delete(component);
            };
        },
        request() {
            cancel();
            timer = setTimeout(() => {
                const [now] = mounted;

                if (now) now.focus();
                else late = true;
            }, delay);
        },
        cancel,
    };
}
