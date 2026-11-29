import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("keeps game assets out of the eager plugin shell", () => {
  const directory = resolve("src/plugins/new-year");
  for (const file of readdirSync(directory).filter((name) => /\.(ts|tsx)$/.test(name) && !name.includes(".test."))) {
    expect(readFileSync(resolve(directory, file), "utf8"), file).not.toMatch(/assets\/newyear|promo-tree\.webp|features\/new-year\/(?!GameRoot)/);
  }
});
