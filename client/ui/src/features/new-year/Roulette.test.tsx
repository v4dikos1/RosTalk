import { render, screen } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import { GAME_NS } from "./locales/game";
import { Roulette } from "./Roulette";

let t: (key: string) => string;
beforeAll(async () => {
  await i18n.changeLanguage("en");
  t = (key) => i18n.t(key, { ns: GAME_NS });
});

it("shows only the server result and permits retry without another balance", () => {
  const props = { balance: 5, busy: false, retry: false, receipt: null, error: "", onOpen: vi.fn() };
  const view = render(<Roulette {...props} />);
  expect(screen.getByRole("button", { name: t("reel.open") })).toBeDisabled();
  expect(screen.queryByText(new RegExp(t("reel.result")))).toBeNull();
  view.rerender(<Roulette {...props} retry error="Offline" />);
  expect(screen.getByRole("button", { name: t("reel.retry") })).toBeEnabled();
  expect(screen.getByRole("alert")).toHaveTextContent("Offline");
  view.rerender(<Roulette {...props} receipt={{ requestId: "id", itemId: "bell-gold", duplicate: true, refund: 2, cost: 6 }} />);
  expect(screen.getByText(new RegExp(`${t("reel.result")}: Golden bell`))).toHaveTextContent(t("reel.duplicate"));
  expect(screen.getByRole("button", { name: t("reel.skip") })).toBeVisible();
});
