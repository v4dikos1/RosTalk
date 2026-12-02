import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { TreeViewer } from "./TreeViewer";

it("renders a public tree with the camera but without editing controls", () => {
  const { container } = render(<TreeViewer locale="en" tree={{ growthDays: 8, background: "aurora", placements: [{ itemId: "ball-red", x: 500, y: 600, scale: 100, rotation: 0 }] }} />);
  expect(screen.getByRole("img", { name: "Red bauble" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Red bauble" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Dusk" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(container.querySelector<HTMLElement>(".ny-camera")!.style.transform).toContain("scale(1.5)");
  expect(screen.getByRole("button", { name: "Whole tree" })).toBeInTheDocument();
});
