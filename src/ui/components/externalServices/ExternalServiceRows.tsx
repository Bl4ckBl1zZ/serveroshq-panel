/** The External section at the end of the Services table: a header row, then one row per service. */
import type { MouseEvent } from "react";
import DashTd from "@/ui/components/dash/DashTd";
import DashTr from "@/ui/components/dash/DashTr";
import FilledIcon from "@/ui/components/icons/FilledIcon";
import ExternalServiceListRow from "@/ui/components/externalServices/ExternalServiceListRow";
import type { ExternalServiceRow } from "@/ui/components/externalServices/externalServices";
import { trans } from "@/ui/lib/i18n";

export default function ExternalServiceRows({
    services,
    open,
    onToggle,
    onOpen,
}: {
    services: ExternalServiceRow[];
    open: boolean;
    onToggle: () => void;
    onOpen: (service: ExternalServiceRow, event: MouseEvent) => void;
}) {
    if (services.length === 0) return null;

    return (
        <>
            <DashTr
                clickable
                className="bg-surface-card-footer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                tabIndex={0}
                aria-expanded={open}
                onClick={onToggle}
                onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onToggle();
                    }
                }}
            >
                <DashTd first height={47.5}>
                    <span className="-ml-1 flex min-w-0 items-center gap-2">
                        <FilledIcon
                            name={open ? "chevron-down" : "chevron-right"}
                            size={14}
                            className="text-fg-muted"
                        />
                        <span
                            className="flex size-[26px] shrink-0 items-center justify-center rounded-[7px] border-[0.5px] border-edge-strong bg-surface-badge shadow-tile dark:border-[#383838]"
                            aria-hidden="true"
                        >
                            <FilledIcon
                                name="globe-fill"
                                size={15}
                                className="text-fg-tertiary"
                            />
                        </span>
                        <span className="flex min-w-0 flex-col">
                            <span className="truncate font-medium tracking-[-0.005em] text-fg-primary">
                                {trans("External")}
                            </span>
                            <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                {services.length === 1
                                    ? trans("Not on your machines · 1 service")
                                    : trans(
                                          "Not on your machines · :count services",
                                          { count: String(services.length) },
                                      )}
                            </span>
                        </span>
                    </span>
                </DashTd>
                <DashTd height={47.5} />
                <DashTd height={47.5}>
                    <span className="truncate tracking-[-0.005em] text-fg-muted">
                        {trans("External")}
                    </span>
                </DashTd>
                <DashTd height={47.5} />
                <DashTd height={47.5} />
                <DashTd height={47.5} />
                <DashTd height={47.5} className="border-r-0!" />
            </DashTr>

            {open
                ? services.map((service) => (
                      <ExternalServiceListRow
                          key={`external-${service.id}`}
                          service={service}
                          nested
                          onOpen={(event) => onOpen(service, event)}
                      />
                  ))
                : null}
        </>
    );
}
