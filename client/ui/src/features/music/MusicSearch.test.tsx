import { render, screen } from "@testing-library/react";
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
      { headers: { "X-RosTalk-Proxy-Token": "local-test" } },
    );
  } finally {
    view.unmount();
    useChatStore.setState({ proxy: previous });
    vi.unstubAllGlobals();
  }
});
