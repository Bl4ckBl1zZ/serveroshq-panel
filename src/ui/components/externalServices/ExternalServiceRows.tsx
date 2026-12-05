/** The External section at the end of the Services table: a header row, then one row per service. */
import type { MouseEvent } from "react";
import DashTd from "@/ui/components/dash/DashTd";
import DashTr from "@/ui/components/dash/DashTr";
import FilledIcon from "@/ui/components/icons/FilledIcon";
import ExternalLogo from "@/ui/components/externalServices/ExternalLogo";
import {
    externalRowSubtitle,
    externalStatus,
    railwayCpu,
    railwayMemory,
} from "@/ui/components/externalServices/externalServices";
import type { ExternalServiceRow } from "@/ui/components/externalServices/externalServices";
import { bytesLabel } from "@/ui/components/machines/machineFormat";
import UsageMeter from "@/ui/components/machines/UsageMeter";
import { trans } from "@/ui/lib/i18n";
import { Link } from "@/ui/lib/inertia";
import { cn } from "@/ui/lib/utils";

function Empty() {
    return <span className="text-fg-faint">–</span>;
}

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
                ? services.map((service) => {
                      const status = externalStatus(service.status);
                      const cpu = service.railway
                          ? railwayCpu(service.railway)
                          : null;
                      const memory = service.railway
                          ? railwayMemory(service.railway)
                          : null;
                      const costed =
                          !!service.railway && service.railway.cost !== null;

                      return (
                          <DashTr
                              key={`external-${service.id}`}
                              clickable
                              onClick={(event) => onOpen(service, event)}
                          >
                              <DashTd first height={51.5}>
                                  <span className="flex min-w-0 items-center gap-2 pl-[22px]">
                                      <ExternalLogo
                                          logo={service.logo}
                                          iconUrl={service.iconUrl}
                                          kind={service.kind}
                                          size={20}
                                      />
                                      <span className="flex min-w-0 flex-col">
                                          <Link
                                              href={service.href}
                                              className="truncate tracking-[-0.005em] text-fg-primary focus-visible:underline focus-visible:outline-none"
                                              onClick={(event) =>
                                                  event.stopPropagation()
                                              }
                                          >
                                              {service.name}
                                          </Link>
                                          <span
                                              className="truncate font-ui-mono text-[11px]/3.5 text-fg-faint"
                                              title={
                                                  costed
                                                      ? trans(
                                                            "Usage this billing period, at Railway’s list prices.",
                                                        )
                                                      : undefined
                                              }
                                          >
                                              {externalRowSubtitle(service)}
                                          </span>
                                      </span>
                                  </span>
                              </DashTd>
                              <DashTd height={51.5}>
                                  <span
                                      className={cn(
                                          "size-1.5 shrink-0 rounded-full",
                                          status.dot,
                                      )}
                                  />
                                  <span
                                      className={cn(
                                          "tracking-[-0.005em]",
                                          status.tone,
                                      )}
                                  >
                                      {status.label}
                                  </span>
                              </DashTd>
                              <DashTd height={51.5}>
                                  <span className="truncate tracking-[-0.005em] text-fg-muted">
                                      {trans("External")}
                                  </span>
                              </DashTd>
                              <DashTd height={51.5}>
                                  {cpu === null ? (
                                      <Empty />
                                  ) : cpu.percent === null ? (
                                      <span
                                          className="text-fg-primary tabular-nums"
                                          title={cpu.title}
                                      >
                                          {cpu.label}
                                      </span>
                                  ) : (
                                      <span title={cpu.title}>
                                          <UsageMeter
                                              percent={cpu.percent}
                                              className="gap-2!"
                                          >
                                              <span className="text-fg-primary">
                                                  {cpu.label}
                                              </span>
                                          </UsageMeter>
                                      </span>
                                  )}
                              </DashTd>
                              <DashTd height={51.5}>
                                  {memory === null ? (
                                      <Empty />
                                  ) : (
                                      <span title={memory.title}>
                                          <UsageMeter
                                              percent={memory.percent}
                                              className="gap-2!"
                                          >
                                              <span className="text-fg-primary">
                                                  {bytesLabel(memory.used)}
                                              </span>
                                          </UsageMeter>
                                      </span>
                                  )}
                              </DashTd>
                              <DashTd height={51.5}>
                                  <Empty />
                              </DashTd>
                              <DashTd height={51.5} className="border-r-0!" />
                          </DashTr>
                      );
                  })
                : null}
        </>
    );
}
