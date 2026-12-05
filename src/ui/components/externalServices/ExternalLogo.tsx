/* eslint-disable @next/next/no-img-element -- an uploaded icon, as service icons are shown */
/** An external service's logo: its uploaded icon, the brand mark it picked, or its kind's icon. */
import type { CSSProperties } from "react";
import FilledIcon from "@/ui/components/icons/FilledIcon";
import { kindIcon } from "@/ui/components/externalServices/externalServices";
import { externalMark } from "@/ui/components/externalServices/externalLogos";
import { cn } from "@/ui/lib/utils";

export default function ExternalLogo({
    logo,
    iconUrl = null,
    kind,
    size = 16,
    className,
}: {
    logo: string | null;
    iconUrl?: string | null;
    kind: string;
    size?: number;
    className?: string;
}) {
    if (iconUrl) {
        return (
            <img
                src={iconUrl}
                alt=""
                className={cn(
                    "shrink-0 rounded-[3px] object-contain",
                    className,
                )}
                style={{ width: `${size}px`, height: `${size}px` }}
            />
        );
    }

    const mark = externalMark(logo);
    if (mark?.kind === "svg") {
        return (
            <span
                className={cn(
                    "inline-flex shrink-0 [&>svg]:size-full",
                    className,
                )}
                style={{ width: `${size}px`, height: `${size}px` }}
                title={mark.title}
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: mark.svg }}
            />
        );
    }
    if (mark) {
        return (
            <svg
                viewBox="0 0 24 24"
                fill="currentColor"
                data-brand=""
                className={cn(
                    "shrink-0 text-(--logo-light) dark:text-(--logo-dark)",
                    className,
                )}
                style={
                    {
                        width: `${size}px`,
                        height: `${size}px`,
                        "--logo-dark": mark.dark,
                        "--logo-light": mark.light,
                    } as CSSProperties
                }
                aria-hidden="true"
            >
                <title>{mark.title}</title>
                <path d={mark.path} />
            </svg>
        );
    }

    return (
        <FilledIcon
            name={kindIcon(kind)}
            size={size}
            className={cn("text-fg-muted", className)}
        />
    );
}
