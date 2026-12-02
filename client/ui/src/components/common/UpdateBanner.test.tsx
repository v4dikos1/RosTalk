import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi, windowChrome } from "@/core";
import type { PendingMandatory, UpdateInfo } from "@/core/api";
import { i18n } from "@/i18n";

import { UpdateBanner } from "./UpdateBanner";

const UPDATE: UpdateInfo = {
  currentVersion: "0.4.1",
  version: "0.5.0",
  notes: null,
  date: null,
  mandatory: false,
  source: "https://updates.example/latest.json",
};

const MANDATORY: UpdateInfo = { ...UPDATE, mandatory: true };

const PENDING: PendingMandatory = {
  version: "0.5.0",
  seenAt: 1_800_000_000,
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
    // A non-mandatory release keeps the strip, with no modal.
    expect(screen.queryByTestId("update-mandatory")).not.toBeInTheDocument();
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

  it("blocks the window for a mandatory release", async () => {
    const install = vi.spyOn(coreApi, "installUpdate").mockResolvedValue();
    vi.spyOn(coreApi, "maybeCheckForUpdate").mockResolvedValue(MANDATORY);
    render(<UpdateBanner />);

    const modal = await screen.findByTestId("update-mandatory");
    expect(modal).toHaveTextContent("Требуется обновление до v0.5.0");
    // No strip, no close, no way past the modal except the update or quitting.
    expect(screen.queryByTestId("update-banner")).not.toBeInTheDocument();
    expect(screen.queryByTestId("update-later")).not.toBeInTheDocument();
    expect(screen.queryByTestId("update-continue")).not.toBeInTheDocument();
    expect(install).not.toHaveBeenCalled();
  });

  it("does not close the mandatory window on Esc or an outside click", async () => {
    vi.spyOn(coreApi, "maybeCheckForUpdate").mockResolvedValue(MANDATORY);
    render(<UpdateBanner />);
    await screen.findByTestId("update-mandatory");

    await userEvent.keyboard("{Escape}");
    // The overlay sets `pointer-events: none` on the page, so the click is
    // dispatched directly; Radix must still keep the dialog open.
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(document.body);

    expect(screen.getByTestId("update-mandatory")).toBeInTheDocument();
  });

  it("installs from the mandatory window after «Обновить»", async () => {
    const install = vi.spyOn(coreApi, "installUpdate").mockResolvedValue();
    vi.spyOn(coreApi, "maybeCheckForUpdate").mockResolvedValue(MANDATORY);
    render(<UpdateBanner />);
    await screen.findByTestId("update-mandatory");

    await userEvent.click(screen.getByTestId("update-install"));

    expect(install).toHaveBeenCalledTimes(1);
  });

  it("quits the client from the mandatory window", async () => {
    const quit = vi.spyOn(windowChrome, "quit").mockResolvedValue();
    vi.spyOn(coreApi, "maybeCheckForUpdate").mockResolvedValue(MANDATORY);
    render(<UpdateBanner />);
    await screen.findByTestId("update-mandatory");

    await userEvent.click(screen.getByTestId("update-quit"));

    expect(quit).toHaveBeenCalledTimes(1);
  });

  it("stays hidden when the check fails", async () => {
    const check = vi
      .spyOn(coreApi, "maybeCheckForUpdate")
      .mockRejectedValue(new Error("the update source is unreachable"));
    const pending = vi
      .spyOn(coreApi, "pendingMandatoryUpdate")
      .mockResolvedValue(null);
    render(<UpdateBanner />);

    await waitFor(() => expect(check).toHaveBeenCalled());
    await waitFor(() => expect(pending).toHaveBeenCalled());
    expect(screen.queryByTestId("update-banner")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("update-check-failed"),
    ).not.toBeInTheDocument();
  });

  it("asks instead of staying silent when a mandatory release is remembered", async () => {
    vi.spyOn(coreApi, "maybeCheckForUpdate").mockRejectedValue(
      new Error("the update source is unreachable"),
    );
    vi.spyOn(coreApi, "pendingMandatoryUpdate").mockResolvedValue(PENDING);
    render(<UpdateBanner />);

    const modal = await screen.findByTestId("update-check-failed");
    expect(modal).toHaveTextContent("Не удалось проверить обновление");
    expect(modal).toHaveTextContent("v0.5.0");
    // The fail-open window is the only state with «Продолжить».
    await userEvent.click(screen.getByTestId("update-continue"));
    expect(
      screen.queryByTestId("update-check-failed"),
    ).not.toBeInTheDocument();
  });

  it("returns to the mandatory window after a successful retry", async () => {
    const check = vi
      .spyOn(coreApi, "maybeCheckForUpdate")
      .mockRejectedValueOnce(new Error("offline"));
    check.mockResolvedValue(MANDATORY);
    vi.spyOn(coreApi, "pendingMandatoryUpdate").mockResolvedValue(PENDING);
    render(<UpdateBanner />);
    await screen.findByTestId("update-check-failed");

    await userEvent.click(screen.getByTestId("update-retry"));

    expect(await screen.findByTestId("update-mandatory")).toHaveTextContent(
      "Требуется обновление до v0.5.0",
    );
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
