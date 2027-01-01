import { describe, expect, it } from "vitest";

import type { RoleView } from "@/core/api";
import {
  emptyMemberFilter,
  filterMemberEntries,
  isMemberFilterActive,
  matchesMemberFilter,
  memberMatchesQuery,
  memberRoleNames,
  normalizeMemberSearch,
  roleFilterOptions,
  type MemberDirectoryEntry,
} from "./memberDirectory";

const roles: RoleView[] = [
  { id: 1, name: "Admin", color: "#f0a04b", position: 100, permissions: [], builtin: true },
  { id: 3, name: "Member", color: "#8ab4f8", position: 10, permissions: [], builtin: true },
  { id: 9, name: "Ёжики", color: null, position: 5, permissions: [], builtin: false },
];

function entry(overrides: Partial<MemberDirectoryEntry> = {}): MemberDirectoryEntry {
  return {
    id: 1,
    nickname: "Марина",
    roleIds: [3],
    roleNames: ["Участник"],
    channelName: "Общий",
    online: true,
    inVoice: true,
    muted: false,
    away: false,
    ...overrides,
  };
}

const t = (key: string): string => {
  const dictionary: Record<string, string> = {
    "users.roleNames.admin": "Администратор",
    "users.roleNames.member": "Участник",
  };
  return dictionary[key] ?? key;
};

describe("memberDirectory filter", () => {
  it("starts inactive and reports any active criterion", () => {
    const initial = emptyMemberFilter();
    expect(isMemberFilterActive(initial)).toBe(false);
    expect(isMemberFilterActive({ ...initial, query: "  " })).toBe(false);
    expect(isMemberFilterActive({ ...initial, query: "аня" })).toBe(true);
    expect(isMemberFilterActive({ ...initial, role: "3" })).toBe(true);
    expect(isMemberFilterActive({ ...initial, voice: "muted" })).toBe(true);
  });

  it("normalizes case in the selected locale and folds рussian ё", () => {
    expect(normalizeMemberSearch("  МАРИНА ", "ru")).toBe("марина");
    expect(normalizeMemberSearch("ЕЩЁ", "ru")).toBe("еще");
    expect(normalizeMemberSearch("ADMIN", "en")).toBe("admin");
    expect(normalizeMemberSearch("Straße", "en")).toBe("straße");
  });

  it("matches nickname, translated role name and channel name", () => {
    const member = entry({
      nickname: "Марина",
      roleNames: ["Администратор"],
      channelName: "Игры",
    });
    expect(memberMatchesQuery(member, "", "ru")).toBe(true);
    expect(memberMatchesQuery(member, "марина", "ru")).toBe(true);
    expect(memberMatchesQuery(member, "АДМИН", "ru")).toBe(true);
    expect(memberMatchesQuery(member, "игры", "ru")).toBe(true);
    expect(memberMatchesQuery(member, "регулярка[", "ru")).toBe(false);
  });

  it("requires every whitespace token across the haystack", () => {
    const member = entry({
      nickname: "Марина",
      roleNames: ["Модератор"],
      channelName: "Игры",
    });
    expect(memberMatchesQuery(member, "марина игры", "ru")).toBe(true);
    expect(memberMatchesQuery(member, "марина общий", "ru")).toBe(false);
  });

  it("filters by role id, no role, and rejects an unknown id", () => {
    const admin = entry({ id: 1, roleIds: [1], nickname: "Alex" });
    const plain = entry({ id: 2, roleIds: [], nickname: "Igor" });
    const any = emptyMemberFilter();
    expect(
      filterMemberEntries([admin, plain], { ...any, role: "1" }, "ru").map((item) => item.id),
    ).toEqual([1]);
    expect(
      filterMemberEntries([admin, plain], { ...any, role: "none" }, "ru").map((item) => item.id),
    ).toEqual([2]);
    expect(
      filterMemberEntries([admin, plain], { ...any, role: "not-a-role" }, "ru"),
    ).toEqual([]);
  });

  it("filters voice presence, muted and away only for online rows", () => {
    const inVoice = entry({ id: 1, online: true, inVoice: true, muted: false, away: false });
    const muted = entry({ id: 2, online: true, inVoice: true, muted: true, away: false });
    const away = entry({ id: 3, online: true, inVoice: false, muted: false, away: true });
    const offline = entry({ id: 4, online: false, inVoice: false, muted: true, away: true });
    const rows = [inVoice, muted, away, offline];
    const base = emptyMemberFilter();
    expect(
      filterMemberEntries(rows, { ...base, voice: "inVoice" }, "ru").map((item) => item.id),
    ).toEqual([1, 2]);
    expect(
      filterMemberEntries(rows, { ...base, voice: "muted" }, "ru").map((item) => item.id),
    ).toEqual([2]);
    expect(
      filterMemberEntries(rows, { ...base, voice: "away" }, "ru").map((item) => item.id),
    ).toEqual([3]);
    expect(matchesMemberFilter(offline, { ...base, voice: "away" }, "ru")).toBe(false);
  });

  it("returns all rows for an inactive filter and a copy, not the same array", () => {
    const rows = [entry()];
    const result = filterMemberEntries(rows, emptyMemberFilter(), "ru");
    expect(result).toEqual(rows);
    expect(result).not.toBe(rows);
  });

  it("resolves localized role names and options highest first", () => {
    expect(memberRoleNames([3, 1], roles, t)).toEqual(["Администратор", "Участник"]);
    expect(roleFilterOptions(roles, t)).toEqual([
      { id: 1, name: "Администратор" },
      { id: 3, name: "Участник" },
      { id: 9, name: "Ёжики" },
    ]);
  });
});
