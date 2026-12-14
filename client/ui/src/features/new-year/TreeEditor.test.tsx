import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TreeEditor } from "./TreeEditor";
import { makeState } from "./server.fixture";

it("places an owned copy at the center using the keyboard and preserves conflict controls", async () => {
  const onDraft = vi.fn();
  const state = makeState({ inventory: [{ itemId: "ball-red", qty: 1 }] });
  const props = { state, draft: null, busy: false, conflict: false, error: "", locale: "en" as const, onDraft, onSave: vi.fn(), onReload: vi.fn(), onReapply: vi.fn() };
  const view = render(<TreeEditor {...props} />);
  const button = screen.getByRole("button", { name: /Red bauble/ });
  await userEvent.click(button);
  button.focus();
  await userEvent.keyboard("{Enter}");
  expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({ placements: [expect.objectContaining({ itemId: "ball-red", x: 500, y: 600 })] }));
  view.rerender(<TreeEditor {...props} draft={onDraft.mock.calls[0]![0]} conflict />);
  const scale = screen.getByRole("spinbutton", { name: "Scale" });
  fireEvent.change(scale, { target: { value: "100.7" } });
  expect(onDraft.mock.lastCall?.[0].placements[0].scale).toBe(101);
  fireEvent.change(scale, { target: { value: "200" } });
  expect(onDraft.mock.lastCall?.[0].placements[0].scale).toBe(140);
  fireEvent.change(scale, { target: { value: "10" } });
  expect(onDraft.mock.lastCall?.[0].placements[0].scale).toBe(60);
  const rotation = screen.getByRole("spinbutton", { name: "Rotation" });
  fireEvent.change(rotation, { target: { value: "-46" } });
  expect(onDraft.mock.lastCall?.[0].placements[0].rotation).toBe(-45);
  fireEvent.change(rotation, { target: { value: "46" } });
  expect(onDraft.mock.lastCall?.[0].placements[0].rotation).toBe(45);
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Reapply" })).toBeEnabled();
});

it("places an ornament on the crown and ignores a press on the background", async () => {
  const onDraft = vi.fn();
  const state = makeState({ inventory: [{ itemId: "ball-red", qty: 1 }] });
  const view = render(<TreeEditor state={state} draft={null} busy={false} conflict={false} error="" locale="en"
    onDraft={onDraft} onSave={vi.fn()} onReload={vi.fn()} onReapply={vi.fn()} />);
  const crown = view.container.querySelector<HTMLElement>(".ny-crown")!;
  crown.getBoundingClientRect = () => ({
    x: 100, y: 100, left: 100, top: 100, width: 400, height: 600, right: 500, bottom: 700, toJSON: () => ({}),
  }) as DOMRect;
  const scene = view.container.querySelector<HTMLElement>(".ny-scene")!;
  await userEvent.click(screen.getByRole("button", { name: /Red bauble/ }));

  // Above the cone: inside the crown box, but empty sky. Nothing happens.
  fireEvent.pointerDown(scene, { button: 0, pointerId: 1, clientX: 140, clientY: 160 });
  fireEvent.pointerUp(scene, { button: 0, pointerId: 1, clientX: 140, clientY: 160 });
  expect(onDraft).not.toHaveBeenCalled();

  // The centre of the crown places at 500/500.
  fireEvent.pointerDown(scene, { button: 0, pointerId: 1, clientX: 300, clientY: 400 });
  fireEvent.pointerUp(scene, { button: 0, pointerId: 1, clientX: 300, clientY: 400 });
  expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({
    placements: [expect.objectContaining({ itemId: "ball-red", x: 500, y: 500 })],
  }));
});

const saved = { itemId: "ball-red", x: 500, y: 600, scale: 100, rotation: 0 };

function renderEditor(patch: Partial<Parameters<typeof TreeEditor>[0]> = {}) {
  const props = {
    state: makeState({ inventory: [{ itemId: saved.itemId, qty: 1 }], layout: { version: 2, background: "dusk", placements: [saved] }, unlockedBackgrounds: ["dusk", "aurora"] }),
    draft: null, busy: false, conflict: false, error: "", locale: "en" as const,
    onDraft: vi.fn(), onSave: vi.fn(), onReload: vi.fn(), onReapply: vi.fn(),
    ...patch,
  };
  return { props, view: render(<TreeEditor {...props} />) };
}

it("shows no layout dock for a saved tree with ornaments and no changes", () => {
  renderEditor();
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
});

it("sends the saved layout back for the active background and offers no reset", async () => {
  const { props } = renderEditor();
  await userEvent.click(screen.getByRole("button", { name: "Dusk" }));
  expect(props.onDraft).toHaveBeenCalledWith({ baseVersion: 2, background: "dusk", placements: [saved] });
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
});

it("offers Cancel and Save for a draft and cancels through the reload callback", async () => {
  const onReload = vi.fn();
  renderEditor({ draft: { baseVersion: 2, background: "aurora", placements: [saved] }, onReload });
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onReload).toHaveBeenCalledTimes(1);
});

it("hides the background group while only one background is unlocked", () => {
  renderEditor({ state: makeState({ unlockedBackgrounds: ["dusk"] }) });
  expect(screen.queryByRole("group", { name: "Background" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Dusk" })).toBeNull();
});

it("closes the ornament controls with the button, keeps the edit and opens them again", async () => {
  const onDraft = vi.fn();
  const { props, view } = renderEditor({ onDraft });
  const placement = () => view.container.querySelector<HTMLButtonElement>("button.ny-placement")!;
  await userEvent.click(placement());
  fireEvent.change(screen.getByRole("spinbutton", { name: "Scale" }), { target: { value: "110" } });
  const draft = onDraft.mock.lastCall![0];
  view.rerender(<TreeEditor {...props} draft={draft} />);
  await userEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("spinbutton", { name: "Scale" })).toBeNull();
  expect(props.onDraft).toHaveBeenCalledTimes(1);
  await userEvent.click(placement());
  expect(screen.getByRole("spinbutton", { name: "Scale" })).toHaveValue(110);
});

it("closes the ornament controls on Escape before the game window", async () => {
  const onEscape = vi.fn();
  const state = makeState({
    inventory: [{ itemId: saved.itemId, qty: 1 }],
    layout: { version: 2, background: "dusk", placements: [saved] },
  });
  const view = render(<div onKeyDown={(event) => { if (event.key === "Escape") onEscape(); }}>
    <TreeEditor state={state} draft={null} busy={false} conflict={false} error="" locale="en"
      onDraft={vi.fn()} onSave={vi.fn()} onReload={vi.fn()} onReapply={vi.fn()} />
  </div>);
  await userEvent.click(view.container.querySelector<HTMLButtonElement>("button.ny-placement")!);
  screen.getByRole("spinbutton", { name: "Scale" }).focus();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("spinbutton", { name: "Scale" })).toBeNull();
  expect(onEscape).not.toHaveBeenCalled();
  await userEvent.click(view.container.querySelector<HTMLButtonElement>("button.ny-placement")!);
  expect(screen.getByRole("spinbutton", { name: "Scale" })).toBeInTheDocument();
});

const full = Array.from({ length: 20 }, (_, i) => ({ itemId: "ball-red", x: 500, y: 100 + i, scale: 100, rotation: 0 }));

async function hangFromShelf() {
  const slot = screen.getByRole("button", { name: /Red bauble: \d+ of 21 free/ });
  await userEvent.click(slot);
  slot.focus();
  await userEvent.keyboard("{Enter}");
}

it("rejects the twenty-first ornament while the cap is on", async () => {
  const onDraft = vi.fn();
  renderEditor({ state: makeState({ inventory: [{ itemId: "ball-red", qty: 21 }], layout: { version: 2, background: "dusk", placements: full } }), onDraft });
  await hangFromShelf();
  expect(onDraft).not.toHaveBeenCalled();
});

it("accepts ornaments past twenty when the server lifted the cap", async () => {
  const onDraft = vi.fn();
  renderEditor({ state: makeState({ maxPlacements: 0, inventory: [{ itemId: "ball-red", qty: 21 }], layout: { version: 2, background: "dusk", placements: full } }), onDraft });
  await hangFromShelf();
  expect(onDraft.mock.lastCall?.[0].placements).toHaveLength(21);
});
