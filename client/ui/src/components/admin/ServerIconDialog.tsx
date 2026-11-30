import { useTranslation } from "react-i18next";

import { ImageCropDialog } from "@/components/common/ImageCropDialog";
import { coreApi } from "@/core";
import type { ChatProxyView } from "@/core/api";
import { AvatarHttpError } from "@/lib/avatars";
import { removeServerIcon, serverIconErrorKey, uploadServerIcon } from "@/lib/serverIcon";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";

async function resolveProxy(): Promise<ChatProxyView | null> {
  const existing = useChatStore.getState().proxy;
  if (existing) {
    return existing;
  }
  const proxy = await coreApi.chatProxy().catch(() => null);
  if (proxy) {
    useChatStore.getState().setProxy(proxy);
  }
  return proxy;
}

export interface ServerIconDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Server icon uploader (stage P35): the same square crop as the avatar,
 * sent to `PUT /server/icon` through the core's loopback proxy. Removing it
 * resets the icon to the server name's initials.
 */
export function ServerIconDialog({ open, onOpenChange }: ServerIconDialogProps) {
  const { t } = useTranslation();
  const iconHash = useCoreStore((store) => store.state?.server?.iconHash ?? "");

  return (
    <ImageCropDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("serverIcon.title")}
      hint={t("serverIcon.hint")}
      empty={t("serverIcon.empty")}
      choose={t("serverIcon.choose")}
      remove={iconHash ? t("serverIcon.remove") : null}
      testId="server-icon"
      errorKey={serverIconErrorKey}
      onSave={async (picture) => {
        const proxy = await resolveProxy();
        if (!proxy) {
          throw new AvatarHttpError(0, "network", "no proxy");
        }
        await uploadServerIcon(proxy, picture);
      }}
      onRemove={async () => {
        const proxy = await resolveProxy();
        if (!proxy) {
          throw new AvatarHttpError(0, "network", "no proxy");
        }
        await removeServerIcon(proxy);
      }}
    />
  );
}
