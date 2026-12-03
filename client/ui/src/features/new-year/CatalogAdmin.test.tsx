import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { useChatStore } from "@/store/chatStore";
import CatalogAdmin from "./CatalogAdmin";

it("uploads an ornament and exposes its configured drop weight", async () => {
  const previous = useChatStore.getState().proxy;
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify([{ id: "ball-red", title: "", rarity: "common", weight: 100 }])))
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: "custom-1", title: "Тестовая игрушка", rarity: "rare", weight: 25 })));
  vi.stubGlobal("fetch", request);
  useChatStore.setState({ proxy: { baseUrl: "http://127.0.0.1:1234", token: "local-test" } });
  const view = render(<CatalogAdmin />);
  try {
    const user = userEvent.setup();
    const picker = await screen.findByLabelText(/Изображение/);
    await user.upload(picker, new File(["sprite"], "Тестовая игрушка.png", { type: "image/png" }));
    await user.selectOptions(screen.getByLabelText("Редкость"), "rare");
    fireEvent.change(screen.getByLabelText("Вес выпадения"), { target: { value: "25" } });
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const options = request.mock.calls[1]![1] as RequestInit;
    expect(options.method).toBe("PUT");
    expect(JSON.parse(String(options.body))).toEqual({
      id: "", title: "Тестовая игрушка", rarity: "rare", weight: 25, image: "c3ByaXRl",
    });
    expect(await screen.findByText("Тестовая игрушка", { selector: "span" })).toBeVisible();
  } finally {
    view.unmount();
    useChatStore.setState({ proxy: previous });
    vi.unstubAllGlobals();
  }
});
