import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { useChatStore } from "@/store/chatStore";
import CatalogAdmin from "./CatalogAdmin";
import { catalogChanceUnits } from "./chances";

it("uploads an ornament with its chance initially zero", async () => {
  const previous = useChatStore.getState().proxy;
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify([{ id: "ball-red", title: "", rarity: "common", weight: 100 }])))
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: "custom-1", title: "Тестовая игрушка", rarity: "rare", weight: 0 })));
  vi.stubGlobal("fetch", request);
  useChatStore.setState({ proxy: { baseUrl: "http://127.0.0.1:1234", token: "local-test" } });
  const view = render(<CatalogAdmin />);
  try {
    const user = userEvent.setup();
    const picker = await screen.findByLabelText(/Изображение/);
    await user.upload(picker, new File(["sprite"], "Тестовая игрушка.png", { type: "image/png" }));
    await user.selectOptions(screen.getByLabelText("Редкость"), "rare");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const options = request.mock.calls[1]![1] as RequestInit;
    expect(options.method).toBe("PUT");
    expect(JSON.parse(String(options.body))).toEqual({
      id: "", title: "Тестовая игрушка", rarity: "rare", weight: 0, image: "c3ByaXRl",
    });
    expect(await screen.findByText("Тестовая игрушка", { selector: "span" })).toBeVisible();
  } finally {
    view.unmount();
    useChatStore.setState({ proxy: previous });
    vi.unstubAllGlobals();
  }
});

it("edits exact percentages independently and saves them together", async () => {
  const previous = useChatStore.getState().proxy;
  const red = { id: "red", title: "Красный", rarity: "common", weight: 33 };
  const gold = { id: "gold", title: "Золотой", rarity: "rare", weight: 67 };
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify([red, gold])))
    .mockResolvedValueOnce(new Response(JSON.stringify([{ ...red, weight: 4000 }, { ...gold, weight: 6000 }])));
  vi.stubGlobal("fetch", request);
  useChatStore.setState({ proxy: { baseUrl: "http://127.0.0.1:1234", token: "local-test" } });
  const view = render(<CatalogAdmin />);
  try {
    const first = await screen.findByLabelText("Шанс выпадения · Красный");
    const second = screen.getByLabelText("Шанс выпадения · Золотой");
    const save = screen.getByRole("button", { name: "Сохранить шансы" });
    expect(first).toHaveValue("33");
    expect(second).toHaveValue("67");
    fireEvent.change(first, { target: { value: "40" } });
    expect(second).toHaveValue("67");
    expect(save).toBeDisabled();
    fireEvent.change(second, { target: { value: "60" } });
    await userEvent.click(save);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String((request.mock.calls[1]![1] as RequestInit).body))).toEqual({
      chances: [
        { id: "red", expectedWeight: 33, weight: 4000 },
        { id: "gold", expectedWeight: 67, weight: 6000 },
      ],
    });
    expect(await screen.findByText("Сохранено")).toBeVisible();
  } finally {
    view.unmount();
    useChatStore.setState({ proxy: previous });
    vi.unstubAllGlobals();
  }
});

it("keeps positive legacy chances eligible when rounding to hundredths", () => {
  const chances = catalogChanceUnits([
    { id: "red", title: "", rarity: "common", weight: 500000 },
    { id: "gold", title: "", rarity: "rare", weight: 500000 },
    { id: "bell", title: "", rarity: "rare", weight: 1 },
    { id: "disabled", title: "", rarity: "rare", weight: 0 },
  ]);
  expect(chances.get("bell")).toBe(1);
  expect(chances.get("disabled")).toBe(0);
  expect([...chances.values()].reduce((total, chance) => total + chance, 0)).toBe(10000);
});

it("clears the chance draft when a metadata response reveals a remote weight change", async () => {
  const previous = useChatStore.getState().proxy;
  const red = { id: "red", title: "Красный", rarity: "common", weight: 6000 };
  const gold = { id: "gold", title: "Золотой", rarity: "rare", weight: 4000 };
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify([red, gold])))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...red, title: "Красный шар", weight: 7000 })));
  vi.stubGlobal("fetch", request);
  useChatStore.setState({ proxy: { baseUrl: "http://127.0.0.1:1234", token: "local-test" } });
  const view = render(<CatalogAdmin />);
  try {
    fireEvent.change(await screen.findByLabelText("Шанс выпадения · Красный"), { target: { value: "50" } });
    fireEvent.change(screen.getByLabelText("Шанс выпадения · Золотой"), { target: { value: "50" } });
    await userEvent.click(screen.getByRole("button", { name: /^Красный/ }));
    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Каталог изменился на сервере");
    expect(screen.getByRole("button", { name: "Сохранить шансы" })).toBeDisabled();
  } finally {
    view.unmount();
    useChatStore.setState({ proxy: previous });
    vi.unstubAllGlobals();
  }
});
