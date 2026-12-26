import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import GameRoot from "./GameRoot";
import { GAME_NS } from "./locales/game";
import { FakeServer, makeState, PROXY } from "./server.fixture";

let server: FakeServer;
const onClose = vi.fn();
const game = (key: string, options: Record<string, unknown> = {}) => i18n.t(key, { ns: GAME_NS, ...options });

function mount(extra: Partial<Parameters<typeof GameRoot>[0]> = {}, strict = false) {
  const ui = <GameRoot proxy={PROXY} serverId="srv" selfId={7} target={{ kind: "self" }} onClose={onClose} {...extra} />;
  return render(strict ? <StrictMode>{ui}</StrictMode> : ui);
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  server = new FakeServer(makeState());
  vi.stubGlobal("fetch", server.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  onClose.mockClear();
});

describe("ornament trades", () => {
  const offer = {
    id: "d646ba43-1c23-40c2-ba4b-1bce271ad087", peer: 8, incoming: true,
    offered: "ball-blue", wanted: "ball-red",
  };

  async function openTrade() {
    server.state.trades = [offer];
    server.state.inventory = [{ itemId: offer.wanted, qty: 1 }];
    mount();
    await screen.findByTestId("ny-today");
    await userEvent.click(screen.getByRole("button", { name: `${game("trade.title")} · 1` }));
    return screen.findByRole("button", { name: game("trade.accept") });
  }

  it("accepts by offer id and peer and uses the returned inventory", async () => {
    const accept = await openTrade();
    const post = vi.fn(async () => new Response(JSON.stringify(makeState({
      trades: [], inventory: [{ itemId: offer.offered, qty: 1 }],
    }))));
    vi.stubGlobal("fetch", post);
    await userEvent.click(accept);
    expect(post).toHaveBeenCalledWith(`${PROXY.baseUrl}/events/new-year/me/trades`, expect.objectContaining({
      method: "POST", body: JSON.stringify({ id: offer.id, peer: offer.peer, action: "accept" }),
    }));
    expect(await screen.findByText(game("trade.done"))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: game("trade.accept") })).toBeNull();
    expect(screen.getByLabelText(game("trade.give"))).toHaveValue(offer.offered);
  });

  it("keeps the option to decline when the only copy is on the tree", async () => {
    server.state.layout.placements = [{ itemId: offer.wanted, x: 500, y: 500, scale: 100, rotation: 0 }];
    expect(await openTrade()).toBeDisabled();
    expect(screen.getByRole("button", { name: game("trade.decline") })).toBeEnabled();
  });

  it("explains that either player may have used their spare copy", async () => {
    server.fail(/POST \/me\/trades/, 409, "not_owned");
    const accept = await openTrade();
    expect(screen.getByText(game("trade.receive"), { exact: false })).toBeInTheDocument();
    await userEvent.click(accept);
    expect(await screen.findByTestId("ny-error")).toHaveTextContent(game("trade.missing"));
  });
});

describe("GameRoot calendar", () => {
  it("opens the window on the dark event preset whatever the app theme", async () => {
    mount();
    await screen.findByTestId("ny-today");
    expect(screen.getByTestId("new-year-game")).toHaveAttribute("data-preset", "rostalk");
  });

  it("sends the proxy header and shows the 31 day calendar with keyboard access", async () => {
    mount();
    expect(await screen.findByTestId("ny-today")).toBeInTheDocument();
    expect(server.calls[0]).toMatchObject({ method: "GET", path: "/me", token: "tok" });
    const grid = screen.getByRole("group", { name: "Calendar" });
    expect(within(grid).getAllByRole("button")).toHaveLength(1);
    expect(within(grid).queryByRole("button", { name: /^December 5,/ })).toBeNull();
    expect(within(grid).getByText("December 5, upcoming")).toBeInTheDocument();
    const day = screen.getByRole("button", { name: "December 3, today" });
    day.focus();
    await userEvent.keyboard("{Enter}");
    expect(day).toHaveAttribute("aria-pressed", "true");
    expect(day).toHaveAttribute("aria-current", "date");
    expect(screen.getByRole("button", { name: "Claim ornament" })).toBeEnabled();
  });

  it("enrolls once on the first active open, also under StrictMode", async () => {
    server = new FakeServer(makeState({ enrolled: false }));
    vi.stubGlobal("fetch", server.fetch);
    mount({}, true);
    await waitFor(() => expect(server.state.enrolled).toBe(true));
    await screen.findByTestId("ny-today");
    expect(server.count("PUT", "/me/enrollment")).toBe(1);
  });

  it("sends one claim POST for a double click and shows the item", async () => {
    server.rolls = ["bell-gold"];
    const release = server.hold(/POST \/me\/claim/);
    mount();
    const claim = await screen.findByRole("button", { name: "Claim ornament" });
    claim.click();
    claim.click();
    release();
    await screen.findByText("You received: Golden bell");
    expect(server.count("POST", "/me/claim")).toBe(1);
    expect(server.calls.find((call) => call.path === "/me/claim")?.body).toEqual({ day: "2026-12-03" });
    expect(screen.queryByRole("button", { name: "Claim ornament" })).toBeNull();
    expect(screen.getByTestId("ny-today")).toHaveTextContent("Golden bell · Rare");
    expect(screen.queryByRole("button", { name: "Water the tree" })).toBeNull();
    expect(server.count("POST", "/me/water")).toBe(0);
  });

  it("re-reads after an already_claimed conflict", async () => {
    mount();
    const claim = await screen.findByRole("button", { name: "Claim ornament" });
    server.state.claims.push({ day: "2026-12-03", itemId: "ball-red" });
    await userEvent.click(claim);
    expect(await screen.findByTestId("ny-error")).toHaveTextContent("already claimed");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Claim ornament" })).toBeNull());
    expect(screen.getByTestId("ny-today")).toHaveTextContent("Red bauble · Common");
  });

  it("ignores an older server's water balance and shows the full tree", async () => {
    const legacyState = { ...makeState({ claims: [{ day: "2026-12-03", itemId: "ball-red" }] }), water: 2, wateredDays: [], growthDays: 0 };
    server.state = legacyState;
    mount();
    await screen.findByTestId("ny-today");
    const scene = screen.getByRole("group", { name: "New Year tree" });
    expect(scene.querySelector(".ny-tree-image")).toHaveAttribute("src", expect.stringContaining("tree-base.webp"));
    expect(screen.queryByRole("button", { name: "Water the tree" })).toBeNull();
  });

  it("is read only in the gallery and a preview before December", async () => {
    server.state = makeState({ phase: "gallery", day: "2027-01-02", claims: [{ day: "2026-12-01", itemId: "ball-red" }] });
    const view = mount();
    await screen.findByTestId("ny-today");
    expect(screen.queryByRole("button", { name: "Claim ornament" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^December 2,/ })).toBeNull();
    expect(screen.getByText("December 2, missed")).toBeInTheDocument();
    expect(server.count("PUT", "/me/enrollment")).toBe(0);
    view.unmount();
    server = new FakeServer(makeState({ phase: "upcoming", day: "", enrolled: false }));
    vi.stubGlobal("fetch", server.fetch);
    mount();
    expect(await screen.findByTestId("ny-before-start")).toHaveTextContent("The tree appears on December 1");
    expect(screen.queryByRole("group", { name: "Calendar" })).toBeNull();
    expect(server.count("PUT", "/me/enrollment")).toBe(0);
  });

  it("shows the layout dock only for a real change and cancels it without saving", async () => {
    const saved = { itemId: "ball-red", x: 500, y: 600, scale: 100, rotation: 0 };
    server.state = makeState({
      inventory: [{ itemId: saved.itemId, qty: 1 }],
      layout: { version: 3, background: "dusk", placements: [saved] },
      unlockedBackgrounds: ["dusk", "aurora"],
    });
    mount();
    const scene = await screen.findByRole("group", { name: "New Year tree" });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Dusk" }));
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Aurora" }));
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    expect(scene).toHaveAttribute("data-background", "aurora");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(scene).toHaveAttribute("data-background", "dusk");
    expect(screen.getByRole("button", { name: "Dusk" })).toHaveAttribute("aria-pressed", "true");
    expect(server.count("PUT", "/me/layout")).toBe(0);

    server.state.phase = "gallery";
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(within(screen.getByRole("group", { name: "New Year tree" })).getByRole("img", { name: "Red bauble" })).toBeVisible();
    expect(screen.getByRole("button", { name: /Red bauble.*0.*1/ })).toBeDisabled();
    expect(server.state.layout.placements).toEqual([saved]);

    server.state.phase = "closed";
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByTestId("ny-fatal")).toHaveTextContent("The event is over.");
    expect(screen.queryByRole("img", { name: "Red bauble" })).toBeNull();
    expect(screen.queryByTestId("ny-today")).toBeNull();
  });

  it("shows the claim slot for an empty calendar and no journal", async () => {
    mount();
    await screen.findByTestId("ny-today");
    expect(screen.getByTestId("ny-today")).toHaveTextContent("Claim ornament");
    expect(screen.queryByTestId("ny-history")).toBeNull();
    expect(screen.queryByText("No changes yet.")).toBeNull();
  });

  it("names the source in one phrase and hides the journal while nothing was credited", async () => {
    mount();
    await screen.findByTestId("ny-today");
    const counter = screen.getByRole("button", { name: game("flakes.label", { count: 0 }) });
    expect(counter).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(counter);
    expect(counter).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(game("reel.source"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: game("reel.open") })).toBeDisabled();
    expect(screen.queryByTestId("ny-history")).toBeNull();
    expect(screen.queryByRole("heading", { name: game("history.title") })).toBeNull();
  });

  it("lists the accruals in the snowflake panel with signed amounts in the server zone", async () => {
    server.state = makeState({
      flakes: 12,
      zone: "Europe/Moscow",
      history: [
        { kind: "voice", delta: 2, at: "2026-12-03T12:05:00Z" },
        { kind: "spin", delta: -6, at: "2026-12-03T10:00:00Z" },
        { kind: "duplicate", delta: 2, at: "2026-12-03T10:00:00Z" },
      ],
    });
    mount();
    await screen.findByTestId("ny-today");
    await userEvent.click(screen.getByRole("button", { name: game("flakes.label", { count: 12 }) }));
    const list = await screen.findByTestId("ny-history");
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(list).toHaveTextContent("+2");
    expect(list).toHaveTextContent("-6");
    expect(list).toHaveTextContent("3:05");
    expect(list).toHaveTextContent(game("history.kind.voice"));
    const refund = within(list).getAllByRole("listitem")[2]!;
    expect(refund).toHaveTextContent(game("history.kind.duplicate"));
    expect(refund).toHaveTextContent("+2");
  });
});

describe("GameRoot failures and lifecycle", () => {
  it("shows a retryable offline error and recovers", async () => {
    server.offline = true;
    mount();
    const fatal = await screen.findByTestId("ny-fatal");
    expect(fatal).toHaveTextContent("unreachable");
    server.offline = false;
    await userEvent.click(within(fatal).getByRole("button", { name: "Retry" }));
    await screen.findByTestId("ny-today");
    expect(screen.queryByTestId("ny-fatal")).toBeNull();
  });

  it("maps an expired session and a closed event", async () => {
    server.fail(/GET \/me/, 401, "unauthenticated");
    const view = mount();
    expect(await screen.findByTestId("ny-fatal")).toHaveTextContent("session expired");
    view.unmount();
    server.state = makeState({ phase: "closed" });
    mount();
    expect(await screen.findByTestId("ny-fatal")).toHaveTextContent("The event is over.");
  });

  it("localizes errors in Russian", async () => {
    await i18n.changeLanguage("ru");
    server.fail(/GET \/me/, 500, "internal");
    mount();
    expect(await screen.findByTestId("ny-fatal")).toHaveTextContent("Ошибка сервера");
  });

  it("ignores a response that arrives after the server changed and aborts the old request", async () => {
    const release = server.hold(/GET \/me/);
    const view = mount();
    await waitFor(() => expect(server.calls).toHaveLength(1));
    const second = new FakeServer(makeState({ flakes: 5 }));
    vi.stubGlobal("fetch", second.fetch);
    view.rerender(<GameRoot proxy={PROXY} serverId="other" selfId={7} target={{ kind: "self" }} onClose={onClose} />);
    await screen.findByTestId("ny-today");
    expect(screen.getByRole("button", { name: /^Snowflakes: \d+$/ })).toHaveTextContent("5");
    await act(async () => { release(); });
    expect(screen.getByRole("button", { name: /^Snowflakes: \d+$/ })).toHaveTextContent("5");
  });

  it("does not apply a response after unmount", async () => {
    const release = server.hold(/GET \/me/);
    const view = mount();
    await waitFor(() => expect(server.calls).toHaveLength(1));
    view.unmount();
    await act(async () => { release(); });
    expect(server.count("PUT", "/me/enrollment")).toBe(0);
    expect(screen.queryByTestId("new-year-game")).toBeNull();
  });

  it("closes through the dialog close button", async () => {
    mount();
    await screen.findByTestId("ny-today");
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("re-reads on window focus and by the Refresh button", async () => {
    mount();
    await screen.findByTestId("ny-today");
    server.state.flakes = 9;
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Snowflakes: \d+$/ })).toHaveTextContent("9"));
    server.state.flakes = 11;
    act(() => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.getByRole("button", { name: /^Snowflakes: \d+$/ })).toHaveTextContent("11"));
  });
});
