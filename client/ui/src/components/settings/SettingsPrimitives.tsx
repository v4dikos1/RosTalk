import { CircleHelp } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * A labelled setting row shared by every settings section.
 *
 * The label column is capped so a short label never drifts a hand's width away
 * from its control; the control column starts right after it and may use the
 * rest of the form width. A hint sits under the whole row, where it has the
 * full width to read as one line instead of a narrow stack. Rows whose label
 * is not self-explanatory take a short `help` text behind a "?" button.
 */
export function SettingRow({
  label,
  hint,
  help,
  settingId,
  children,
}: {
  label: string;
  hint?: string;
  help?: string;
  settingId?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [helpOpen, setHelpOpen] = useState(false);

  return (
    <div data-setting-row data-setting-id={settingId} className="py-2">
      <div className="grid grid-cols-[200px_minmax(0,1fr)] items-center gap-x-5">
        <div className="flex min-w-0 items-center gap-1">
          <p className="min-w-0 break-words text-[13px] font-medium text-foreground">
            {label}
          </p>
          {help ? (
            <Tooltip open={helpOpen} onOpenChange={setHelpOpen}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={t("voice.help.label", { name: label })}
                  className="flex size-4 shrink-0 items-center justify-center text-faint transition-colors duration-150 hover:text-foreground focus-visible:text-foreground"
                  data-testid="setting-help"
                  onFocus={(event) => {
                    // Radix closes a tooltip when the focused row scrolls into
                    // view in a short window. Re-open it after that scroll.
                    const node = event.currentTarget;
                    requestAnimationFrame(() => {
                      requestAnimationFrame(() => {
                        if (
                          document.activeElement === node &&
                          node.matches(":focus-visible")
                        ) {
                          setHelpOpen(true);
                        }
                      });
                    });
                  }}
                >
                  <CircleHelp className="size-4" aria-hidden />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-64">{help}</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
        <div
          data-setting-control
          className="flex min-w-0 items-center gap-2"
        >
          {children}
        </div>
      </div>
      {hint ? (
        <p className="mt-1 break-words text-[11px] text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

/**
 * A vertical stack of settings groups. Each group is a direct child and owns
 * one section: 20 px above the hairline, 16 px below it to the title. The
 * first group starts flush with the body and the last one ends flush, so the
 * dividers only ever sit between groups.
 */
export function SettingsGroups({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "divide-y divide-border [&>*]:pt-4 [&>*]:pb-5 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Small sentence-case heading of a settings group. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h3 className="mb-1 text-[11px] font-medium text-faint">{children}</h3>
  );
}
