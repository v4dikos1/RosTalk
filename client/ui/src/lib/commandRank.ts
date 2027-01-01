export type CommandScope = "#" | "@" | ">";

interface SearchItem {
  scope: CommandScope;
  group: string;
  label: string;
  hint?: string;
}

export function splitCommandQuery(query: string) {
  const text = query.trimStart();
  const first = text[0];
  const scope: CommandScope | null =
    first === "#" || first === "@" || first === ">" ? first : null;
  return { scope, term: scope ? text.slice(1).trimStart() : text };
}

// Corresponding keys on standard US and Russian keyboards. Convert the
// search term only, leaving the input and server-provided names untouched.
const english = "`qwertyuiop[]asdfghjkl;'zxcvbnm,./";
const russian = "ёйцукенгшщзхъфывапролджэячсмитьбю.";

function otherLayout(term: string) {
  const [from, to] = /[а-яё]/.test(term)
    ? [russian, english]
    : [english, russian];
  return Array.from(term, (char) => to[from.indexOf(char)] ?? char).join("");
}

function score(item: SearchItem, term: string) {
  const label = item.label.trim().toLowerCase();
  if (label === term) return 0;
  if (label.startsWith(term)) return 1;
  if (label.includes(term)) return 2;
  if (item.scope === "@") return -1;
  if (`${item.hint ?? ""} ${item.group}`.toLowerCase().includes(term)) return 3;
  return -1;
}

function matches<T extends SearchItem>(items: T[], term: string) {
  // Keep group headings together. Stable sorting retains tree order on ties.
  const groups = new Map<string, T[]>();
  const ranked = items
    .map((item) => ({ item, rank: score(item, term) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank);
  for (const { item } of ranked) {
    const group = groups.get(item.group);
    if (group) group.push(item);
    else groups.set(item.group, [item]);
  }
  return [...groups.values()].flat();
}

export function rankCommands<T extends SearchItem>(items: T[], query: string) {
  const { scope, term } = splitCommandQuery(query);
  const scoped = scope ? items.filter((item) => item.scope === scope) : items;
  const needle = term.trim().toLowerCase();
  const direct = needle ? matches(scoped, needle) : scoped;
  if (direct.length) return { items: direct, correction: null };
  const alternative = otherLayout(needle);
  const fallback = alternative !== needle ? matches(scoped, alternative) : [];
  return { items: fallback, correction: fallback.length ? alternative : null };
}
