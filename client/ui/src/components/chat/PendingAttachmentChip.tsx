import { FileImage, FileText, RotateCw, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { formatFileSize } from "@/lib/chat";
import { cn } from "@/lib/utils";

import type { PendingAttachment } from "./useChatUploads";

export interface PendingAttachmentChipProps {
  item: PendingAttachment;
  onRemove: (localId: number) => void;
  onRetry?: ((localId: number) => void) | undefined;
  retryDisabled?: boolean | undefined;
}

/**
 * One file in the composer queue: a 40 px thumbnail, the name and one line of
 * state. A broken or missing preview becomes a neutral tile instead of the
 * browser's broken-image icon. Transient failures expose an inline manual retry
 * action when the parent provides `onRetry`.
 */
export function PendingAttachmentChip({
  item,
  onRemove,
  onRetry,
  retryDisabled = false,
}: PendingAttachmentChipProps) {
  const { t } = useTranslation();
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const broken = item.previewUrl !== null && brokenUrl === item.previewUrl;
  const uploading = item.id === null && item.error === null;
  const showImage = item.image && item.previewUrl !== null && !broken;
  const canRetry = Boolean(item.error && item.retryable && onRetry);
  const progress = Math.max(
    0,
    Math.min(1, Number.isFinite(item.progress) ? item.progress : 0),
  );

  const meta = item.error
    ? t(`chat.uploadError.${item.error}`)
    : item.id !== null
      ? formatFileSize(item.size)
      : `${Math.round(progress * 100)}%`;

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
          onError={() => setBrokenUrl(item.previewUrl)}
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

      <span className={cn("min-w-0 flex-1", canRetry ? "pr-11" : "pr-5")}>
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

      <span className="absolute top-1 right-1 flex items-center gap-0.5">
        {canRetry ? (
          <button
            type="button"
            disabled={retryDisabled}
            aria-label={t("chat.uploadQueue.retryFile", { name: item.name })}
            title={t("chat.uploadQueue.retry")}
            onClick={() => onRetry?.(item.localId)}
            data-testid="upload-retry"
            className="flex size-5 items-center justify-center rounded text-foreground/80 hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent disabled:hover:text-foreground/80"
          >
            <RotateCw className="size-3" aria-hidden />
          </button>
        ) : null}
        <button
          type="button"
          aria-label={t("common.cancel")}
          onClick={() => onRemove(item.localId)}
          data-testid="upload-remove"
          className="flex size-5 items-center justify-center rounded text-faint hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <X className="size-3" aria-hidden />
        </button>
      </span>

      {uploading ? (
        <span className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-border">
          <span
            className="block h-full bg-accent transition-transform duration-150"
            style={{
              transform: `scaleX(${progress})`,
              transformOrigin: "left",
            }}
          />
        </span>
      ) : null}
    </div>
  );
}
