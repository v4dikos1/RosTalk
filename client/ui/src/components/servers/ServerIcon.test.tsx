import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { ServerGeneral } from "@/components/admin/ServerGeneral";
import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import { AvatarHttpError, avatarUrl } from "@/lib/avatars";
import { serverIconErrorKey } from "@/lib/serverIcon";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { ServerIcon } from "./ServerIcon";

describe("ServerIcon", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    useChatStore.setState({ proxy: { baseUrl: "fixture://chat", token: "t" } });
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
      actionError: null,
    });
    useSettingsStore.setState({
      settings: structuredClone(fixtureSettings),
      loaded: true,
      error: null,
    });
  });

  it("falls back to the server name's initials without a hash", () => {
    render(<ServerIcon name="Очаг друзей" iconHash="" />);

    expect(screen.getByTestId("server-icon")).toBeInTheDocument();
    expect(screen.queryByTestId("server-icon-image")).toBeNull();
    expect(screen.getByText("ОД")).toBeInTheDocument();
  });

  it("resolves an uploaded hash through the content-addressed avatar route", () => {
    const hash = "c".repeat(64);
    const dataUrl = "data:image/png;base64,AAAA";
    window.localStorage.setItem(
      "rostalk.fixture.avatars.v1",
      JSON.stringify({ [hash]: dataUrl }),
    );
    render(<ServerIcon name="Очаг друзей" iconHash={hash} />);

    // jsdom never fires the image load that Radix waits for, so the picture
    // element is not in the tree here. The root carries the hash the image
    // will request, and that URL is the same one user avatars use.
    expect(screen.getByTestId("server-icon")).toHaveAttribute(
      "data-icon-hash",
      hash,
    );
    expect(
      avatarUrl({ baseUrl: "fixture://chat", token: "t" }, hash),
    ).toBe(dataUrl);
  });
});

describe("ServerGeneral icon uploader", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
      actionError: null,
    });
    useSettingsStore.setState({
      settings: structuredClone(fixtureSettings),
      loaded: true,
      error: null,
    });
  });

  function renderGeneral(canManageServer: boolean) {
    return render(
      <TooltipProvider delayDuration={0}>
        <ServerGeneral
          server={fixtureState.server}
          canManageServer={canManageServer}
        />
      </TooltipProvider>,
    );
  }

  it("hides the uploader and the icon without manage_server", () => {
    renderGeneral(false);

    expect(screen.queryByTestId("server-icon-upload")).toBeNull();
    expect(screen.queryByTestId("server-icon")).toBeNull();
    expect(
      screen.getByText("Нужно право «Управление сервером»"),
    ).toBeInTheDocument();
  });

  it("offers the uploader with manage_server", () => {
    renderGeneral(true);

    expect(screen.getByTestId("server-icon-upload")).toHaveTextContent(
      "Загрузить иконку",
    );
    expect(screen.getByTestId("server-icon")).toHaveTextContent("ОД");
  });
});

describe("serverIconErrorKey", () => {
  it("maps the avatar error statuses and keeps an icon-specific fallback", () => {
    expect(serverIconErrorKey(new AvatarHttpError(413, "file_too_large", ""))).toBe(
      "avatar.errors.tooLarge",
    );
    expect(serverIconErrorKey(new AvatarHttpError(415, "unsupported_type", ""))).toBe(
      "avatar.errors.unsupported",
    );
    expect(serverIconErrorKey(new AvatarHttpError(400, "invalid_image", ""))).toBe(
      "avatar.errors.invalid",
    );
    expect(serverIconErrorKey(new AvatarHttpError(429, "rate_limited", ""))).toBe(
      "avatar.errors.rate",
    );
    expect(serverIconErrorKey(new AvatarHttpError(403, "permission_denied", ""))).toBe(
      "avatar.errors.denied",
    );
    expect(serverIconErrorKey(new AvatarHttpError(503, "unavailable", ""))).toBe(
      "avatar.errors.network",
    );
    // A local failure that matches no status is the icon's own message, not
    // "the avatar was not saved".
    expect(serverIconErrorKey(new Error("canvas"))).toBe(
      "serverIcon.errors.failed",
    );
  });
});
