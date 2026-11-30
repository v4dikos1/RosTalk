import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";

import { Select, SelectItem } from "./select";

function Fruits({ disabled = false }: { disabled?: boolean }) {
  const [value, setValue] = useState("apple");
  return (
    <Select
      value={value}
      onValueChange={setValue}
      disabled={disabled}
      aria-label="Фрукт"
      data-testid="fruit"
    >
      <SelectItem value="apple">Яблоко</SelectItem>
      <SelectItem value="banana">Банан</SelectItem>
      <SelectItem value="low">Низкое</SelectItem>
    </Select>
  );
}

describe("Select", () => {
  it("shows the label of the selected item and proxies the trigger attributes", () => {
    render(<Fruits />);

    const trigger = screen.getByTestId("fruit");
    // The value is part of the accessible name, not just the visible text.
    expect(trigger).toHaveAccessibleName("Фрукт: Яблоко");
    expect(trigger).toHaveTextContent("Яблоко");
    expect(screen.queryByRole("menuitemradio")).toBeNull();
  });

  it("announces a selected non-first value in the accessible name", () => {
    render(
      <Select value="banana" aria-label="Фрукт" data-testid="fruit">
        <SelectItem value="apple">Яблоко</SelectItem>
        <SelectItem value="banana">Банан</SelectItem>
      </Select>,
    );

    expect(screen.getByTestId("fruit")).toHaveAccessibleName("Фрукт: Банан");
  });

  it("names a label-wrapped select with the label and the value", () => {
    render(
      <label>
        <span>Роль</span>
        <Select value="admin" data-testid="role">
          <SelectItem value="member">Участник</SelectItem>
          <SelectItem value="admin">Администратор</SelectItem>
        </Select>
      </label>,
    );

    // The wrapping label used to win on its own; the visible value is now part
    // of the name too.
    expect(screen.getByTestId("role")).toHaveAccessibleName(
      "Роль Администратор",
    );
  });

  it("opens on click and reports the picked value", async () => {
    const onValueChange = vi.fn();
    render(
      <Select value="apple" onValueChange={onValueChange} data-testid="fruit">
        <SelectItem value="apple">Яблоко</SelectItem>
        <SelectItem value="banana">Банан</SelectItem>
      </Select>,
    );

    await userEvent.click(screen.getByTestId("fruit"));
    const banana = screen.getByRole("menuitemradio", { name: "Банан" });
    await userEvent.click(banana);

    expect(onValueChange).toHaveBeenCalledWith("banana");
    await waitFor(() =>
      expect(screen.queryByRole("menuitemradio")).toBeNull(),
    );
    // Focus goes back to the control that opened the list.
    expect(screen.getByTestId("fruit")).toHaveFocus();
  });

  it("opens with Enter and selects with the keyboard", async () => {
    function Controlled() {
      const [value, setValue] = useState("apple");
      return (
        <Select
          value={value}
          onValueChange={setValue}
          data-testid="fruit"
        >
          <SelectItem value="apple">Яблоко</SelectItem>
          <SelectItem value="banana">Банан</SelectItem>
          <SelectItem value="cherry">Вишня</SelectItem>
        </Select>
      );
    }
    render(<Controlled />);

    const trigger = screen.getByTestId("fruit");
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("menu")).toBeInTheDocument();

    // The current item is highlighted first; one step down picks the next.
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("menu")).toBeNull(),
    );
    expect(screen.getByTestId("fruit")).toHaveTextContent("Банан");
  });

  it("opens with Space and moves the highlight with the arrow keys", async () => {
    const onValueChange = vi.fn();
    render(
      <Select value="apple" onValueChange={onValueChange} data-testid="fruit">
        <SelectItem value="apple">Яблоко</SelectItem>
        <SelectItem value="banana">Банан</SelectItem>
      </Select>,
    );

    const trigger = screen.getByTestId("fruit");
    trigger.focus();
    await userEvent.keyboard(" ");
    const banana = await screen.findByRole("menuitemradio", {
      name: "Банан",
    });
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(banana).toHaveAttribute("data-highlighted"));
    await userEvent.keyboard("{Enter}");
    expect(onValueChange).toHaveBeenCalledWith("banana");
  });

  it("jumps to an item by typeahead", async () => {
    const onValueChange = vi.fn();
    render(
      <Select value="apple" onValueChange={onValueChange} data-testid="fruit">
        <SelectItem value="apple">Яблоко</SelectItem>
        <SelectItem value="banana">Банан</SelectItem>
        <SelectItem value="low">Низкое</SelectItem>
      </Select>,
    );

    await userEvent.click(screen.getByTestId("fruit"));
    const low = await screen.findByRole("menuitemradio", { name: "Низкое" });
    await userEvent.keyboard("н");
    await waitFor(() => expect(low).toHaveAttribute("data-highlighted"));
    await userEvent.keyboard("{Enter}");
    expect(onValueChange).toHaveBeenCalledWith("low");
  });

  it("closes on Esc and returns focus to the trigger", async () => {
    render(<Fruits />);

    const trigger = screen.getByTestId("fruit");
    await userEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("does not open while disabled", async () => {
    const onValueChange = vi.fn();
    render(
      <Select
        value="apple"
        onValueChange={onValueChange}
        disabled
        data-testid="fruit"
      >
        <SelectItem value="apple">Яблоко</SelectItem>
        <SelectItem value="banana">Банан</SelectItem>
      </Select>,
    );

    const trigger = screen.getByTestId("fruit");
    expect(trigger).toBeDisabled();
    await userEvent.click(trigger);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("works inside a modal dialog", async () => {
    function DialogWithSelect() {
      const [value, setValue] = useState("720p");
      return (
        <Dialog open>
          <DialogContent showClose={false}>
            <DialogTitle>Стрим</DialogTitle>
            <Select
              value={value}
              onValueChange={setValue}
              aria-label="Качество"
              data-testid="dialog-quality"
            >
              <SelectItem value="720p">720p · 30</SelectItem>
              <SelectItem value="source">Исходное</SelectItem>
            </Select>
          </DialogContent>
        </Dialog>
      );
    }
    render(<DialogWithSelect />);

    await userEvent.click(screen.getByTestId("dialog-quality"));
    const source = await screen.findByRole("menuitemradio", {
      name: "Исходное",
    });
    await userEvent.click(source);

    await waitFor(() =>
      expect(screen.getByTestId("dialog-quality")).toHaveTextContent(
        "Исходное",
      ),
    );
    // The dialog is still open: picking an option is not a dialog dismissal.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
