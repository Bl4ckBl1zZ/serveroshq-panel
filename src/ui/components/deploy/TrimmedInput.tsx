/**
 * Vue's `v-model.trim` on a native input: the field keeps what you type
 * (spaces between words too) while the model gets the trimmed text, and the
 * field itself is trimmed when it loses focus. A controlled React input that
 * trimmed on every keystroke would swallow the space before the next word.
 */
import { useState } from 'react';
import type { ComponentProps, FocusEvent } from 'react';

type Props = Omit<ComponentProps<'input'>, 'value' | 'onChange'> & {
    value: string;
    onValueChange: (value: string) => void;
};

export default function TrimmedInput({ value, onValueChange, onBlur, ...rest }: Props) {
    const [draft, setDraft] = useState(value);
    const [seen, setSeen] = useState(value);

    // The model changed from outside (a reset, a picked template): show it.
    if (value !== seen) {
        setSeen(value);
        if (value !== draft.trim()) setDraft(value);
    }

    return (
        <input
            {...rest}
            value={draft}
            onChange={(event) => {
                const raw = event.target.value;
                setDraft(raw);
                setSeen(raw.trim());
                onValueChange(raw.trim());
            }}
            onBlur={(event: FocusEvent<HTMLInputElement>) => {
                setDraft((current) => current.trim());
                onBlur?.(event);
            }}
        />
    );
}
