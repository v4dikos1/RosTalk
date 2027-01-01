import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { useChatStore } from "@/store/chatStore";
import { MusicSearch } from "./MusicSearch";

it("searches through the authenticated proxy and selects a canonical track", async () => {
  const previous = useChatStore.getState().proxy;
  const request = vi.fn().mockResolvedValue(
    new Response(JSON.stringify([{
      url: "https://soundcloud.com/artist/track?utm_source=fixture",
      title: "Test Track",
      author: "Artist",
    }])),
  );
  vi.stubGlobal("fetch", request);
  useChatStore.setState({ proxy: { baseUrl: "http://127.0.0.1:1234", token: "local-test" } });
  const select = vi.fn();
  const view = render(<MusicSearch onSelect={select} />);
  try {
    const user = userEvent.setup();
    await user.click(screen.getByText("Найти трек"));
    await user.type(screen.getByRole("searchbox"), "rose & june");
    await user.click(screen.getByRole("button", { name: "Найти" }));
    await user.click(await screen.findByRole("button", { name: /Test Track.*Artist/ }));
    expect(select).toHaveBeenCalledWith("https://soundcloud.com/artist/track");
    expect(request).toHaveBeenCalledWith(
      "http://127.0.0.1:1234/music/search?q=rose+%26+june",
      expect.objectContaining({
        headers: { "X-RosTalk-Proxy-Token": "local-test" },
      }),
    );
  } finally {
    view.unmount();
    useChatStore.setState({ proxy: previous });
    vi.unstubAllGlobals();
  }
});

it("drops a search response after the query changed while the request was in flight", async () => {
  const previous = useChatStore.getState().proxy;
  let resolveRequest: (response: Response) => void = () => {};
  const request = vi.fn().mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        resolveRequest = resolve;
      }),
  );
  vi.stubGlobal("fetch", request);
  useChatStore.setState({
    proxy: { baseUrl: "http://127.0.0.1:1234", token: "local-test" },
  });
  const select = vi.fn();
  const view = render(<MusicSearch onSelect={select} />);
  try {
    const user = userEvent.setup();
    await user.click(screen.getByText("Найти трек"));
    const box = screen.getByRole("searchbox");
    await user.type(box, "first");
    await user.click(screen.getByRole("button", { name: "Найти" }));
    expect(request).toHaveBeenCalledTimes(1);

    await user.clear(box);
    await user.type(box, "second");
    resolveRequest(
      new Response(
        JSON.stringify([
          {
            url: "https://soundcloud.com/artist/stale",
            title: "Stale track",
            author: "Old",
          },
        ]),
        { status: 200 },
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByRole("button", { name: /Stale track/ })).toBeNull();
    expect(screen.queryByText("Поиск…")).toBeNull();
    expect(screen.getByRole("button", { name: "Найти" })).toBeEnabled();
  } finally {
    view.unmount();
    useChatStore.setState({ proxy: previous });
    vi.unstubAllGlobals();
  }
});
