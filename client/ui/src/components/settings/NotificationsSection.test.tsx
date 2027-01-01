import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import type { ClientSettings } from "@/core/api";
import { fixtureSettings } from "@/mock/fixtures";
import { useSettingsStore } from "@/store/settingsStore";

import { NotificationsSection } from "./NotificationsSection";

function prepare(notifications?: Partial<ClientSettings["notifications"]>) {
  const settings = structuredClone(fixtureSettings);
  if (notifications) {
    settings.notifications = { ...settings.notifications, ...notifications };
  }
  useSettingsStore.setState({ settings, loaded: true, error: null });
}

describe("NotificationsSection preview", () => {
  beforeEach(() => {
    vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (settings) => settings,
    );
  });

  it("opens with the keyboard and shows the disabled preferences summary", async () => {
    const user = userEvent.setup();
    prepare();
    render(<NotificationsSection />);

    const toggle = screen.getByTestId("notifications-preview-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("notifications-preview")).toBeNull();

    toggle.focus();
    await user.keyboard("{Enter}");

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveTextContent("Скрыть примеры");
    expect(screen.getByTestId("notifications-preview-summary")).toHaveTextContent(
      "Уведомления выключены · ЛС и упоминания · текст показывается",
    );
    for (const id of ["direct", "mention", "channel"]) {
      const row = screen.getByTestId(`notifications-preview-example-${id}`);
      expect(row).toHaveAttribute("data-outcome", "no-banner");
      expect(row).toHaveTextContent("Без баннера");
    }
  });

  it("updates the synthetic examples and scope summary live with the settings", async () => {
    const user = userEvent.setup();
    prepare();
    render(<NotificationsSection />);
    await user.click(screen.getByTestId("notifications-preview-toggle"));

    await user.click(screen.getByTestId("settings-notifications-enabled"));
    await waitFor(() =>
      expect(
        screen.getByTestId("notifications-preview-summary"),
      ).toHaveTextContent(
        "Уведомления включены · ЛС и упоминания · текст показывается",
      ),
    );
    const direct = screen.getByTestId("notifications-preview-example-direct");
    const mention = screen.getByTestId("notifications-preview-example-mention");
    const channel = screen.getByTestId("notifications-preview-example-channel");
    expect(direct).toHaveAttribute("data-outcome", "banner-with-text");
    expect(direct).toHaveTextContent("Иван");
    expect(direct).toHaveTextContent("Текст сообщения");
    expect(mention).toHaveAttribute("data-outcome", "banner-with-text");
    expect(mention).toHaveTextContent("#пример");
    expect(channel).toHaveAttribute("data-outcome", "no-banner");

    await user.click(screen.getByRole("button", { name: "Все сообщения" }));
    await waitFor(() =>
      expect(
        screen.getByTestId("notifications-preview-summary"),
      ).toHaveTextContent(
        "Уведомления включены · Все сообщения · текст показывается",
      ),
    );
    expect(channel).toHaveAttribute("data-outcome", "banner-with-text");

    await user.click(screen.getByTestId("settings-notifications-show-text"));
    await waitFor(() =>
      expect(
        screen.getByTestId("notifications-preview-summary"),
      ).toHaveTextContent(
        "Уведомления включены · Все сообщения · текст скрыт",
      ),
    );
    for (const row of [direct, mention, channel]) {
      expect(row).toHaveAttribute("data-outcome", "banner-title-only");
    }
    expect(within(direct).queryByText("Текст сообщения")).toBeNull();
    expect(within(channel).queryByText(/Текст сообщения/)).toBeNull();
  });
});
