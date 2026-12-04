/** resources/js/components/AlertError.vue */
import { Alert, AlertDescription, AlertTitle } from '@/ui/components/ui/alert';
import { trans } from '@/ui/lib/i18n';
import { SolarAlertCircle as AlertCircle } from '@/ui/lib/solarIcons';

type Props = {
    errors: string[];
    title?: string;
};

export default function AlertError({ errors, title }: Props) {
    const uniqueErrors = Array.from(new Set(errors));

    return (
        <Alert variant="destructive">
            <AlertCircle className="size-4" />
            <AlertTitle>{title ?? trans('Something went wrong.')}</AlertTitle>
            <AlertDescription>
                <ul className="list-inside list-disc text-sm">
                    {uniqueErrors.map((error, index) => (
                        <li key={index}>{error}</li>
                    ))}
                </ul>
            </AlertDescription>
        </Alert>
    );
}
