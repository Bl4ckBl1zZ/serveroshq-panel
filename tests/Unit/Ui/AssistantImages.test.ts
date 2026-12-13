import { expect, test } from 'vitest';
import { unsentImages } from '@/ui/components/workspace/AssistantPanel';

test('sending only clears the submitted copies of an image', () => {
    const first = { url: 'data:image/png;base64,QQ==' };
    const repeated = { ...first };
    const remaining = unsentImages([first, repeated], [first]);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toBe(repeated);
    expect(unsentImages([repeated], [first])[0]).toBe(repeated);
    expect(unsentImages([first, repeated], [first, repeated])).toEqual([]);
});
