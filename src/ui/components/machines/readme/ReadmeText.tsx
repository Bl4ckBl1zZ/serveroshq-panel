import { Fragment } from 'react';
import { segments } from '@/ui/components/machines/readme/readme';

export default function ReadmeText({ text }: { text: string }) {
    const parts = segments(text);

    return (
        <>
            {parts.map((part, index) =>
                part.mark === 'bold' ? (
                    <span key={index} className="font-medium text-fg-primary">
                        {part.text}
                    </span>
                ) : part.mark === 'risk' ? (
                    <span key={index} className="font-medium text-status-down">
                        {part.text}
                    </span>
                ) : (
                    <Fragment key={index}>{part.text}</Fragment>
                ),
            )}
        </>
    );
}
