'use client';

/** resources/js/components/PasswordInput.vue */
import { useState } from 'react';
import type { ComponentProps, Ref } from 'react';
import { Input } from '@/ui/components/ui/input';
import { trans } from '@/ui/lib/i18n';
import { SolarEye as Eye, SolarEyeOff as EyeOff } from '@/ui/lib/solarAuthIcons';
import { cn } from '@/ui/lib/utils';

type Props = Omit<ComponentProps<'input'>, 'type' | 'ref'> & {
    /** Safari's password rules hint, passed through to the input. */
    passwordrules?: string;
    /** The input element (Vue exposed `focus()` and `$el`). */
    ref?: Ref<HTMLInputElement>;
};

/** Everything but className goes to the input (Vue's inheritAttrs: false + v-bind="$attrs"). */
export default function PasswordInput({ className, ref, ...attrs }: Props) {
    const [showPassword, setShowPassword] = useState(false);

    return (
        <div className="relative">
            <Input ref={ref} type={showPassword ? 'text' : 'password'} className={cn('pr-10', className)} {...attrs} />
            <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className={cn(
                    'absolute inset-y-0 right-0 flex items-center rounded-r-md px-3 text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none',
                )}
                aria-label={showPassword ? trans('Hide password') : trans('Show password')}
                tabIndex={-1}
            >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
        </div>
    );
}
