import { useTranslation } from "react-i18next";

import type { ChatTarget } from "@/core/api";
import { conversationKey } from "@/lib/chat";
import { useCoreStore } from "@/store/coreStore";
import { useTypingStore } from "@/store/typingStore";

/**
 * Who is typing in the open conversation (stage P39).
 *
 * A quiet line between the feed and the composer. The text is static — no
 * animation — and the region is announced politely, so a screen reader does not
 * interrupt the message being read. The server owns the expiry; the store
 * removes a typist when their TTL fires, their message arrives or they leave.
 */
export function TypingIndicator({ target }: { target: ChatTarget }) {
  const { t } = useTranslation();
  const key = conversationKey(target);
  const typists = useTypingStore((state) => state.typists[key]);
  const state = useCoreStore((store) => store.state);
  const supported = state?.server?.chatTyping === true;
  const selfUserId = state?.selfUserId ?? 0;
  if (!supported || !typists) {
    return null;
  }
  // The store drops a typist when their own expiry timer fires, so the list it
  // hands over is already current: reading the clock during render would make
  // the output depend on when React happens to re-render.
  const names = Object.entries(typists)
    .filter(([userId]) => Number(userId) !== selfUserId)
    .map(([userId]) => {
      const id = Number(userId);
      const user = state?.users.find((entry) => entry.id === id);
      const member = state?.members.find((entry) => entry.id === id);
      return user?.nickname ?? member?.nickname ?? "";
    })
    .filter((name) => name.length > 0);
  if (names.length === 0) {
    return null;
  }
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="typing-indicator"
      className="shrink-0 px-4 pb-1 text-[11px] leading-tight text-faint"
    >
      {typingText(t, names)}
    </div>
  );
}

type Translate = ReturnType<typeof useTranslation>["t"];

function typingText(t: Translate, names: string[]): string {
  const [first = "", second = ""] = names;
  if (names.length === 1) {
    return t("chat.typingOne", { a: first });
  }
  if (names.length === 2) {
    return t("chat.typingTwo", { a: first, b: second });
  }
  if (names.length <= 4) {
    return t("chat.typingFew", {
      a: first,
      b: second,
      count: names.length - 2,
    });
  }
  return t("chat.typingMany");
}
