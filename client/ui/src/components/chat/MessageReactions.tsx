import { useTranslation } from "react-i18next";

import { coreApi } from "@/core";
import type { MemberView, MessageView, UserView } from "@/core/api";
import { cn } from "@/lib/utils";
import { runCoreAction, useCoreStore } from "@/store/coreStore";

const NO_USERS: UserView[] = [];
const NO_MEMBERS: MemberView[] = [];

/**
 * Emoji reactions of one message (stage P39).
 *
 * The server always sends the complete list, so the chips render straight from
 * the message; a click only asks the server to toggle and the list arrives as a
 * `reactionsUpdated` delta. The chip is pressed for the caller's own reaction
 * and carries the names in its tooltip. Nothing is drawn on a server that does
 * not advertise `chatReactions`, and chips are inert while offline.
 */
export function MessageReactions({
  message,
  selfUserId,
}: {
  message: MessageView;
  selfUserId: number;
}) {
  const { t } = useTranslation();
  const enabled = useCoreStore(
    (store) => store.state?.server?.chatReactions === true,
  );
  const connected = useCoreStore(
    (store) => store.state?.connection === "connected",
  );
  const users = useCoreStore((store) => store.state?.users ?? NO_USERS);
  const members = useCoreStore((store) => store.state?.members ?? NO_MEMBERS);
  const reactions = message.reactions ?? [];
  if (!enabled || reactions.length === 0) {
    return null;
  }

  return (
    <div className="mt-1 flex flex-wrap gap-1" data-testid="message-reactions">
      {reactions.map((reaction) => {
        const mine = reaction.userIds.includes(selfUserId);
        return (
          <button
            key={reaction.emoji}
            type="button"
            aria-pressed={mine}
            aria-label={t(
              mine ? "chat.reactionChipMine" : "chat.reactionChip",
              { emoji: reaction.emoji, count: reaction.count },
            )}
            title={
              connected
                ? reactionNames(t, reaction.userIds, users, members, selfUserId)
                : t("chat.reactionOffline")
            }
            disabled={!connected}
            onClick={() => {
              if (!connected) {
                return;
              }
              void runCoreAction(() =>
                coreApi.reactMessage(message.id, reaction.emoji, !mine),
              );
            }}
            data-testid={`reaction-chip-${reaction.emoji}`}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] leading-none transition-colors duration-150 disabled:cursor-default disabled:opacity-60",
              mine
                ? "border-accent/70 bg-accent/15 text-foreground"
                : "border-border bg-raised text-muted hover:border-accent/40 hover:text-foreground",
            )}
          >
            <span aria-hidden className="text-sm leading-none">
              {reaction.emoji}
            </span>
            <span className="tabular-nums" data-testid="reaction-count">
              {reaction.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

type Translate = ReturnType<typeof useTranslation>["t"];

/**
 * Names for the tooltip. The caller is "you"; a user the mirror does not know
 * is a generic "participant" instead of an empty chip hint.
 */
function reactionNames(
  t: Translate,
  userIds: readonly number[],
  users: readonly UserView[],
  members: readonly MemberView[],
  selfUserId: number,
): string {
  const names = userIds.map((id) => {
    if (id === selfUserId) {
      return t("chat.reactionYou");
    }
    const user = users.find((entry) => entry.id === id);
    if (user) {
      return user.nickname;
    }
    const member = members.find((entry) => entry.id === id);
    return member?.nickname ?? t("chat.reactionParticipant");
  });
  const [first = "", second = "", third = ""] = names;
  if (names.length <= 1) {
    return first;
  }
  if (names.length === 2) {
    return t("chat.reactionNamesTwo", { a: first, b: second });
  }
  if (names.length === 3) {
    return t("chat.reactionNamesThree", { a: first, b: second, c: third });
  }
  return t("chat.reactionNamesMore", {
    a: first,
    b: second,
    count: names.length - 2,
  });
}
