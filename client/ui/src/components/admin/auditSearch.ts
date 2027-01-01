import type { ChannelView, LocalePreference } from "@/core/api";
import type { AdminAuditEntry, AdminRole, AdminUser } from "@/lib/admin";
import { normalizeMemberSearch } from "@/lib/memberDirectory";

/** Display data used to resolve names and IDs of loaded audit entries. */
export interface AuditSearchContext {
  roles: readonly AdminRole[];
  channels: readonly ChannelView[];
  users: readonly AdminUser[];
  actionLabel: (action: string) => string;
  localActorLabel: string;
}

const ID_TOKEN = /^#(\d+)$/u;

function auditEntryIds(entry: AdminAuditEntry): Set<string> {
  const ids = new Set<string>([String(entry.id), String(entry.actorId)]);
  if (entry.targetUserId > 0) {
    ids.add(String(entry.targetUserId));
  }
  if (entry.targetChannelId > 0) {
    ids.add(String(entry.targetChannelId));
  }
  if (entry.targetRoleId > 0) {
    ids.add(String(entry.targetRoleId));
  }
  return ids;
}

/**
 * Search text of one loaded audit entry: both the machine action and its
 * localized label, the displayed actor (including the localized CLI fallback
 * when the server sent no actor name), target names and details. Numeric IDs
 * are matched separately and exactly, not as text substrings.
 */
export function auditSearchText(
  entry: AdminAuditEntry,
  context: AuditSearchContext,
): string {
  const parts = [
    entry.action,
    context.actionLabel(entry.action),
    entry.actorName || context.localActorLabel,
    entry.details,
  ];
  if (entry.targetUserId > 0) {
    const user = context.users.find((item) => item.id === entry.targetUserId);
    if (user) {
      parts.push(user.nickname);
    }
  }
  if (entry.targetChannelId > 0) {
    const channel = context.channels.find((item) => item.id === entry.targetChannelId);
    if (channel) {
      parts.push(channel.name);
    }
  }
  if (entry.targetRoleId > 0) {
    const role = context.roles.find((item) => item.id === entry.targetRoleId);
    if (role) {
      parts.push(role.name);
    }
  }
  return parts.filter(Boolean).join(" ");
}

/**
 * Filters loaded audit entries by a whitespace-separated AND query. Matching
 * is case-insensitive, NFKC-normalized and folds Russian ё to е in the active
 * locale, like the roster filter. A token written as `#<digits>` must equal
 * an entry, actor, target user, channel or role ID exactly; all other tokens
 * match the displayed text.
 */
export function filterAuditEntries(
  entries: readonly AdminAuditEntry[],
  query: string,
  locale: LocalePreference,
  context: AuditSearchContext,
): AdminAuditEntry[] {
  const tokens = normalizeMemberSearch(query, locale)
    .split(/\s+/u)
    .filter(Boolean);
  if (tokens.length === 0) {
    return entries.slice();
  }
  return entries.filter((entry) => {
    const ids = auditEntryIds(entry);
    const haystack = normalizeMemberSearch(
      auditSearchText(entry, context),
      locale,
    );
    return tokens.every((token) => {
      const id = ID_TOKEN.exec(token);
      if (id) {
        return ids.has(id[1]!);
      }
      return haystack.includes(token);
    });
  });
}
