/** resources/js/components/DeleteUser.vue */
import { useRef } from 'react';
import Heading from '@/ui/components/Heading';
import InputError from '@/ui/components/InputError';
import PasswordInput from '@/ui/components/PasswordInput';
import { Button } from '@/ui/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/ui/components/ui/dialog';
import { Label } from '@/ui/components/ui/label';
import { trans } from '@/ui/lib/i18n';
import { Form } from '@/ui/lib/inertia';
import { destroy } from '@/ui/routes/profile';

export default function DeleteUser() {
    const passwordInput = useRef<HTMLInputElement>(null);

    return (
        <div className="space-y-6">
            <Heading variant="small" title={trans('Delete account')} description={trans('Delete your account and all of its resources')} />
            <div className="space-y-4 rounded-lg border border-red-100 bg-red-50 p-4 dark:border-red-200/10 dark:bg-red-700/10">
                <div className="relative space-y-0.5 text-red-600 dark:text-red-100">
                    <p className="font-medium">{trans('Warning')}</p>
                    <p className="text-sm">{trans('Please proceed with caution, this cannot be undone.')}</p>
                </div>
                <Dialog>
                    <DialogTrigger asChild>
                        <Button variant="destructive" data-test="delete-user-button">
                            {trans('Delete account')}
                        </Button>
                    </DialogTrigger>
                    <DialogContent>
                        <Form
                            {...destroy.form()}
                            resetOnSuccess
                            onError={() => passwordInput.current?.focus()}
                            options={{
                                preserveScroll: true,
                            }}
                            className="space-y-6"
                        >
                            {({ errors, processing, reset, clearErrors }) => (
                                <>
                                    <DialogHeader className="space-y-3">
                                        <DialogTitle>{trans('Are you sure you want to delete your account?')}</DialogTitle>
                                        <DialogDescription>
                                            {trans(
                                                'Once your account is deleted, all of its resources and data will also be permanently deleted. Please enter your password to confirm you would like to permanently delete your account.',
                                            )}
                                        </DialogDescription>
                                    </DialogHeader>

                                    <div className="grid gap-2">
                                        <Label htmlFor="password" className="sr-only">
                                            {trans('Password')}
                                        </Label>
                                        <PasswordInput id="password" name="password" ref={passwordInput} placeholder={trans('Password')} />
                                        <InputError message={errors.password} />
                                    </div>

                                    <DialogFooter className="gap-2">
                                        <DialogClose asChild>
                                            <Button
                                                variant="secondary"
                                                onClick={() => {
                                                    clearErrors();
                                                    reset();
                                                }}
                                            >
                                                {trans('Cancel')}
                                            </Button>
                                        </DialogClose>

                                        <Button type="submit" variant="destructive" disabled={processing} data-test="confirm-delete-user-button">
                                            {trans('Delete account')}
                                        </Button>
                                    </DialogFooter>
                                </>
                            )}
                        </Form>
                    </DialogContent>
                </Dialog>
            </div>
        </div>
    );
}
