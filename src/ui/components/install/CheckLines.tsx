/** resources/js/components/install/CheckLines.vue */
import type { Check } from '@/ui/lib/install';
import CheckRow from './CheckRow';
import * as ui from './styles';

export default function CheckLines({ lines }: { lines: Check[] }) {
    return (
        <ul className={ui.rows}>
            {lines.map((line) => (
                <CheckRow key={line.text} status={line.status}>
                    <p className="text-fg-secondary">{line.text}</p>
                </CheckRow>
            ))}
        </ul>
    );
}
