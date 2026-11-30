import { ChevronDown } from "lucide-react";
import {
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * Single-choice dropdown in the shape of a select (stage P34, ADR 0024 sibling).
 *
 * The native select popup looked foreign next to the app's own menus, and its
 * options could not be styled. This is Radix DropdownMenu with radio items,
 * so keyboard navigation, typeahead, Esc with focus returned to the trigger and
 * collision-aware placement come from the primitives the rest of the UI already
 * uses; `@radix-ui/react-select` is deliberately not a dependency.
 *
 * The API stays close to the old native wrapper: `value` + `onValueChange` +
 * `SelectItem`. `value` accepts a number because several callers keep ids as
 * numbers; `onValueChange` always reports a string, so a numeric caller keeps
 * its `Number(...)` conversion at the call site.
 *
 * The accessible name of the trigger contains both the caller's label and the
 * selected value: `<label>` text plus the visible value span through
 * `aria-labelledby`, or `<aria-label>: <value>` when the caller passes
 * `aria-label`. A labelable button would otherwise be announced as the label
 * alone, because the label's text wins over the button's content.
 */
export interface SelectProps {
  value: string | number;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  className?: string;
  contentClassName?: string;
  id?: string;
  align?: "start" | "center" | "end";
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "data-testid"?: string;
  children: ReactNode;
}

/** One option of a [`Select`]; `value` is compared as a string. */
export interface SelectItemProps {
  value: string | number;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

export function SelectItem({
  value,
  disabled,
  className,
  children,
}: SelectItemProps) {
  return (
    <DropdownMenuRadioItem
      value={String(value)}
      disabled={disabled}
      className={className}
    >
      {children}
    </DropdownMenuRadioItem>
  );
}

/** Finds the children of the item whose `value` matches, for the trigger. */
function selectedLabel(
  children: ReactNode,
  value: string,
): ReactNode | null {
  let found: ReactNode | null = null;
  const visit = (node: ReactNode): void => {
    if (found !== null) {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!isValidElement(node)) {
      return;
    }
    const element = node as ReactElement<{
      value?: string | number;
      children?: ReactNode;
    }>;
    if (element.type === SelectItem) {
      if (String(element.props.value) === value) {
        found = element.props.children ?? null;
      }
      return;
    }
    visit(element.props.children);
  };
  visit(children);
  return found;
}

/** Flattens an option label to text for the accessible name. */
function nodeText(node: ReactNode): string {
  if (typeof node === "string") {
    return node;
  }
  if (typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(nodeText).join("");
  }
  if (isValidElement(node)) {
    const element = node as ReactElement<{ children?: ReactNode }>;
    return nodeText(element.props.children);
  }
  return "";
}

export function Select({
  value,
  onValueChange,
  disabled = false,
  className,
  contentClassName,
  id,
  align = "start",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "data-testid": testId,
  children,
}: SelectProps) {
  const current = String(value);
  const selected = selectedLabel(children, current);
  const selectedText = nodeText(selected).trim();
  const valueId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // A caller's <label> names the button (the text of a labelable element wins
  // over its own content), which used to hide the selected value from the
  // accessible name. Point aria-labelledby at that label and at the visible
  // value span, so a screen reader announces both. The label has no id of its
  // own, so one is assigned here once; the value span id comes from useId.
  const [labelId, setLabelId] = useState<string | null>(null);
  useEffect(() => {
    const label = triggerRef.current?.closest("label");
    if (!label) {
      return;
    }
    if (!label.id) {
      label.id = `${valueId}label`;
    }
    setLabelId(label.id);
  }, [valueId]);

  // With an explicit aria-label the caller owns the wording; append the value.
  const accessibleLabel = ariaLabel
    ? selectedText
      ? `${ariaLabel}: ${selectedText}`
      : ariaLabel
    : undefined;
  const labelledBy = accessibleLabel
    ? undefined
    : ariaLabelledBy
      ? `${ariaLabelledBy} ${valueId}`
      : labelId
        ? `${labelId} ${valueId}`
        : undefined;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          ref={triggerRef}
          type="button"
          id={id}
          disabled={disabled}
          aria-label={accessibleLabel}
          aria-labelledby={labelledBy}
          data-testid={testId}
          className={cn(
            "flex h-8 min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-background px-2 text-[12px] text-foreground",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            "disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          <span id={valueId} className="min-w-0 flex-1 truncate text-left">
            {selected}
          </span>
          <ChevronDown className="size-3.5 shrink-0 opacity-60" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className={cn(
          "min-w-[var(--radix-dropdown-menu-trigger-width)]",
          contentClassName,
        )}
      >
        <DropdownMenuRadioGroup value={current} onValueChange={onValueChange}>
          {children}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
