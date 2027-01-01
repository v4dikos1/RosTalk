import { describe, expect, it } from "vitest";

import { rankCommands } from "./commandRank";

const items = [
  { scope: "#", group: "Channels", label: "Game room", hint: "Cinema" },
  { scope: "#", group: "Channels", label: "Games" },
  { scope: "#", group: "Channels", label: "Game" },
  { scope: "#", group: "Channels", label: "Общий" },
  { scope: "@", group: "People", label: "Gamer" },
  { scope: ">", group: "Actions", label: "Open game" },
] as const;

describe("rankCommands", () => {
  it("orders exact, prefix and substring matches while keeping ties stable", () => {
    const result = rankCommands([...items], "  GAME ");
    expect(result.items.map((item) => item.label)).toEqual([
      "Game", "Game room", "Games", "Gamer", "Open game",
    ]);
    expect(rankCommands([...items], "# Cinema").items).toEqual([items[0]]);
    expect(rankCommands([...items], ">game").items).toEqual([items[5]]);
    expect(rankCommands([...items], "@game").items).toEqual([items[4]]);
  });

  it("uses the opposite layout only when the current scope has no literal hit", () => {
    const direct = { scope: "@" as const, group: "People", label: "J,obq" };
    const all = [...items, direct];
    expect(rankCommands(all, "J,obq")).toEqual({ items: [direct], correction: null });
    expect(rankCommands(all, " # J,obq")).toEqual({
      items: [items[3]], correction: "общий",
    });
    expect(rankCommands(all, "@Пфьук")).toEqual({
      items: [items[4]], correction: "gamer",
    });
    expect(rankCommands(all, ">J,obq")).toEqual({ items: [], correction: null });
  });
});
