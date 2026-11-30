import { useTranslation } from "react-i18next";

import { ImageCropDialog } from "@/components/common/ImageCropDialog";
import { coreApi } from "@/core";
import type { ChatProxyView } from "@/core/api";
import {
  AvatarHttpError,
  avatarErrorKey,
  removeAvatar,
  uploadAvatar,
} from "@/lib/avatars";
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

export interface AvatarDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Change-avatar dialog (stage P11): choose a picture, frame a square and send
 * the 256x256 PNG through the core's loopback proxy.
 */
export function AvatarDialog({ open, onOpenChange }: AvatarDialogProps) {
  const { t } = useTranslation();
  const state = useCoreStore((store) => store.state);
  const self = state?.users.find((user) => user.id === state.selfUserId);

  return (
    <ImageCropDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("avatar.title")}
      hint={t("avatar.hint")}
      empty={t("avatar.empty")}
      choose={t("avatar.choose")}
      remove={self?.avatarHash ? t("avatar.remove") : null}
      testId="avatar"
      errorKey={avatarErrorKey}
      onSave={async (picture) => {
        const proxy = await resolveProxy();
        if (!proxy) {
          throw new AvatarHttpError(0, "network", "no proxy");
        }
        await uploadAvatar(proxy, picture);
      }}
      onRemove={async () => {
        const proxy = await resolveProxy();
        if (!proxy) {
          throw new AvatarHttpError(0, "network", "no proxy");
        }
        await removeAvatar(proxy);
      }}
    />
  );
}
