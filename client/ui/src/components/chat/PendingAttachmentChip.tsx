import { FileImage, FileText, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { formatFileSize } from "@/lib/chat";
import { cn } from "@/lib/utils";

import type { PendingAttachment } from "./useChatUploads";

export interface PendingAttachmentChipProps {
  item: PendingAttachment;
  onRemove: (localId: number) => void;
}

/**
 * One file in the composer queue: a 40 px thumbnail, the name and one line of
 * state. A broken or missing preview becomes a neutral tile instead of the
 * browser's broken-image icon.
 */
export function PendingAttachmentChip({
  item,
  onRemove,
}: PendingAttachmentChipProps) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false);
  const uploading = item.id === null && item.error === null;
  const showImage = item.image && item.previewUrl !== null && !broken;

  const meta = item.error
    ? t(`chat.uploadError.${item.error}`)
    : item.id !== null
      ? formatFileSize(item.size)
      : `${Math.round(item.progress * 100)}%`;

  return (
    <div
      className={cn(
        "relative flex h-14 w-60 items-center gap-2 overflow-hidden rounded-lg border p-2",
        item.error ? "border-danger/50 bg-danger/10" : "border-border bg-raised",
      )}
      data-testid="upload-item"
    >
      {showImage ? (
        <img
          src={item.previewUrl ?? undefined}
          alt={item.name}
          onError={() => setBroken(true)}
          className="size-10 shrink-0 rounded border border-border object-cover"
        />
      ) : (
        <span
          className="flex size-10 shrink-0 items-center justify-center rounded border border-border bg-hover text-faint"
          data-testid="upload-thumb-fallback"
        >
          {item.image ? (
            <FileImage className="size-4" aria-hidden />
          ) : (
            <FileText className="size-4" aria-hidden />
          )}
        </span>
      )}

      <span className="min-w-0 flex-1 pr-4">
        <span
          className="block truncate text-xs font-medium text-foreground"
          title={item.name}
        >
          {item.name}
        </span>
        <span
          className={cn(
            "block truncate text-[11px]",
            item.error ? "text-danger" : "text-faint",
          )}
          title={meta}
        >
          {meta}
        </span>
      </span>

      <button
        type="button"
        aria-label={t("common.cancel")}
        onClick={() => onRemove(item.localId)}
        className="absolute top-1 right-1 flex size-5 items-center justify-center rounded text-faint hover:bg-hover hover:text-foreground"
      >
        <X className="size-3" aria-hidden />
      </button>

      {uploading ? (
        <span className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-border">
          <span
            className="block h-full bg-accent transition-transform duration-150"
            style={{
              transform: `scaleX(${item.progress})`,
              transformOrigin: "left",
            }}
          />
        </span>
      ) : null}
    </div>
  );
}
