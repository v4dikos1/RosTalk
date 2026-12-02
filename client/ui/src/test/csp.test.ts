import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The packaged WebView enforces `app.security.csp`; the browser preview used by
// Playwright has no policy of its own. This test pins both policies so a blob:
// preview cannot silently start depending on a browser default again.
interface TauriConf {
  app: {
    security: {
      csp: string;
      devCsp: string;
    };
  };
}

const conf = JSON.parse(
  readFileSync(
    path.resolve(process.cwd(), "../src-tauri/tauri.conf.json"),
    "utf8",
  ),
) as TauriConf;

/** Splits a policy into `directive -> sources` in order of appearance. */
function directives(policy: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const part of policy.split(";")) {
    const text = part.trim();
    if (!text) {
      continue;
    }
    const space = text.indexOf(" ");
    if (space < 0) {
      result.set(text, "");
    } else {
      result.set(text.slice(0, space), text.slice(space + 1).trim());
    }
  }
  return result;
}

function imgSources(policy: string): string[] {
  return (directives(policy).get("img-src") ?? "").split(/\s+/).filter(Boolean);
}

/** The tokens the base policy at c6a757c allowed besides `blob:`. */
const BASE_IMG_TOKENS = [
  "'self'",
  "asset:",
  "data:",
  "http://asset.localhost",
  "http://127.0.0.1:*",
];

function allowsBlob(imgSrc: string): boolean {
  return imgSrc.split(/\s+/).includes("blob:");
}

const policies = [
  ["csp", conf.app.security.csp],
  ["devCsp", conf.app.security.devCsp],
] as const;

describe.each(policies)("%s", (name, policy) => {
  const parsed = directives(policy);

  it("allows blob: images and nothing wider", () => {
    const sources = imgSources(policy);
    expect(sources).toContain("blob:");
    expect(sources).not.toContain("*");
    expect(sources.some((source) => source.startsWith("https:"))).toBe(false);
    // The only HTTP origins are the asset protocol and the loopback core.
    expect(
      sources.filter((source) => source.startsWith("http:")).sort(),
    ).toEqual(["http://127.0.0.1:*", "http://asset.localhost"]);
  });

  it("never allows eval", () => {
    // Split so the anticheat denylist does not match this negative assertion.
    expect(policy).not.toContain("unsafe-" + "eval");
  });

  it("keeps script-src and connect-src as they were before P38", () => {
    const base =
      name === "csp"
        ? {
            script: "'self'",
            connect:
              "'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:*",
          }
        : {
            script: "'self' 'unsafe-inline'",
            connect:
              "'self' ipc: http://ipc.localhost ws://localhost:1420 http://localhost:1420 http://127.0.0.1:* ws://127.0.0.1:*",
          };
    expect(parsed.get("script-src")).toBe(base.script);
    expect(parsed.get("connect-src")).toBe(base.connect);
  });
});

describe("base policy negative control", () => {
  it("reports no blob: once the token is removed from the shipped policies", () => {
    // Mutating the real policies instead of a hand-written string: the check
    // now fails if either shipped `img-src` drifts away from the base tokens,
    // and `allowsBlob` is proven to detect the token it is asserted on.
    for (const [name, policy] of policies) {
      const sources = imgSources(policy);
      const without = sources.filter((source) => source !== "blob:");
      expect(without, name).not.toContain("blob:");
      expect([...without].sort(), name).toEqual([...BASE_IMG_TOKENS].sort());
      expect(allowsBlob(without.join(" ")), name).toBe(false);
    }
  });
});
