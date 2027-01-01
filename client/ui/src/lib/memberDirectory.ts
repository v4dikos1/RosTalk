import type { LocalePreference, RoleView } from "@/core/api";
import { roleName } from "@/lib/roles";

/** The voice part of the member filter; "any" keeps every row. */
export type MemberVoiceFilter = "any" | "inVoice" | "muted" | "away";

/** Ephemeral UI-only filter state of the roster. Nothing is persisted. */
export interface MemberFilter {
  query: string;
  /** "any", "none" or one role id as a string (the Select value type). */
  role: string;
  voice: MemberVoiceFilter;
}

/** One flattened member, online or offline, used by the filter. */
export interface MemberDirectoryEntry {
  id: number;
  nickname: string;
  roleIds: readonly number[];
  /** Role names in the current interface language. */
  roleNames: readonly string[];
  /** Channel name, or the localized "not in a channel" label. */
  channelName: string;
  online: boolean;
  inVoice: boolean;
  /** Muted by the server, by the member, or locally for the viewer. */
  muted: boolean;
  away: boolean;
}

export interface MemberRoleOption {
  id: number;
  name: string;
}

/** A fresh, inactive filter. A function to keep callers from sharing one. */
export function emptyMemberFilter(): MemberFilter {
  return { query: "", role: "any", voice: "any" };
}

export function isMemberFilterActive(filter: MemberFilter): boolean {
  return (
    filter.query.trim() !== "" ||
    filter.role !== "any" ||
    filter.voice !== "any"
  );
}

/**
 * Search text normalized for the selected interface language (not the OS):
 * compatibility forms, lower case and the Russian ё folded to е.
 */
export function normalizeMemberSearch(
  text: string,
  locale: LocalePreference,
): string {
  const language = locale === "ru" ? "ru-RU" : "en-GB";
  return text
    .normalize("NFKC")
    .toLocaleLowerCase(language)
    .replace(/ё/g, "е")
    .trim();
}

/**
 * True when every whitespace-separated token of the query appears in the
 * nickname, a role name or the channel name. An empty query matches.
 */
export function memberMatchesQuery(
  entry: MemberDirectoryEntry,
  query: string,
  locale: LocalePreference,
): boolean {
  const tokens = normalizeMemberSearch(query, locale)
    .split(/\s+/u)
    .filter(Boolean);
  if (tokens.length === 0) {
    return true;
  }
  const haystack = normalizeMemberSearch(
    [entry.nickname, entry.channelName, ...entry.roleNames].join(" "),
    locale,
  );
  return tokens.every((token) => haystack.includes(token));
}

export function matchesMemberFilter(
  entry: MemberDirectoryEntry,
  filter: MemberFilter,
  locale: LocalePreference,
): boolean {
  if (!memberMatchesQuery(entry, filter.query, locale)) {
    return false;
  }
  if (filter.role === "none") {
    if (entry.roleIds.length > 0) {
      return false;
    }
  } else if (filter.role !== "any") {
    const id = Number(filter.role);
    if (!Number.isInteger(id) || !entry.roleIds.includes(id)) {
      return false;
    }
  }
  switch (filter.voice) {
    case "inVoice":
      return entry.online && entry.inVoice;
    case "muted":
      return entry.online && entry.muted;
    case "away":
      return entry.online && entry.away;
    case "any":
      return true;
  }
}

export function filterMemberEntries<T extends MemberDirectoryEntry>(
  entries: readonly T[],
  filter: MemberFilter,
  locale: LocalePreference,
): T[] {
  if (!isMemberFilterActive(filter)) {
    return entries.slice();
  }
  return entries.filter((entry) => matchesMemberFilter(entry, filter, locale));
}

/** Resolved, localized role names of one member, highest role first. */
export function memberRoleNames(
  roleIds: readonly number[],
  roles: readonly RoleView[],
  t: (key: string) => string,
): string[] {
  return roles
    .filter((role) => roleIds.includes(role.id))
    .slice()
    .sort(
      (a, b) =>
        b.position - a.position ||
        a.name.localeCompare(b.name) ||
        a.id - b.id,
    )
    .map((role) => roleName(role, t));
}

/** Roles offered by the role filter, in the same order as the profile. */
export function roleFilterOptions(
  roles: readonly RoleView[],
  t: (key: string) => string,
): MemberRoleOption[] {
  return roles
    .map((role) => ({ id: role.id, name: roleName(role, t), position: role.position }))
    .sort(
      (a, b) =>
        b.position - a.position ||
        a.name.localeCompare(b.name) ||
        a.id - b.id,
    )
    .map(({ id, name }) => ({ id, name }));
}
