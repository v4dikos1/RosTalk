import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import type { UpdateInfo } from "@/core/api";
import { i18n } from "@/i18n";

import { UpdateBanner } from "./UpdateBanner";

const UPDATE: UpdateInfo = {
  currentVersion: "0.4.1",
  version: "0.5.0",
  notes: null,
  date: null,
  source: "https://updates.example/latest.json",
};

describe("UpdateBanner", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the announced version after the daily check", async () => {
    const check = vi
      .spyOn(coreApi, "maybeCheckForUpdate")
      .mockResolvedValue(UPDATE);
    render(<UpdateBanner />);

    expect(await screen.findByTestId("update-banner")).toHaveTextContent(
      "Доступна v0.5.0",
    );
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("hides on «Позже» without checking again", async () => {
    const check = vi
      .spyOn(coreApi, "maybeCheckForUpdate")
      .mockResolvedValue(UPDATE);
    render(<UpdateBanner />);
    await screen.findByTestId("update-banner");

    await userEvent.click(screen.getByTestId("update-later"));

    expect(screen.queryByTestId("update-banner")).not.toBeInTheDocument();
    // The next check is a day away; dismissing does not trigger one.
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("installs only after «Обновить»", async () => {
    const install = vi.spyOn(coreApi, "installUpdate").mockResolvedValue();
    vi.spyOn(coreApi, "maybeCheckForUpdate").mockResolvedValue(UPDATE);
    render(<UpdateBanner />);
    await screen.findByTestId("update-banner");
    expect(install).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId("update-install"));

    expect(install).toHaveBeenCalledTimes(1);
  });

  it("stays hidden when the check fails", async () => {
    const check = vi
      .spyOn(coreApi, "maybeCheckForUpdate")
      .mockRejectedValue(new Error("the update source is unreachable"));
    render(<UpdateBanner />);

    await waitFor(() => expect(check).toHaveBeenCalled());
    expect(screen.queryByTestId("update-banner")).not.toBeInTheDocument();
  });

  it("stays hidden when no newer release is offered", async () => {
    const check = vi
      .spyOn(coreApi, "maybeCheckForUpdate")
      .mockResolvedValue(null);
    render(<UpdateBanner />);

    await waitFor(() => expect(check).toHaveBeenCalled());
    expect(screen.queryByTestId("update-banner")).not.toBeInTheDocument();
  });
});
