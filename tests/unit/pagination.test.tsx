// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Pagination, usePagination } from "../../src/components/pagination";

afterEach(cleanup);

function List({ count }: { count: number }) {
  const pagination = usePagination(Array.from({ length: count }, (_, i) => i + 1));
  return <><div data-testid="items">{pagination.items.join(",")}</div><Pagination {...pagination} /></>;
}

it("navigates pages and clamps the current page when records are removed", () => {
  const view = render(<List count={53} />);
  expect(screen.getByText("Showing 1–25 of 53")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("Showing 26–50 of 53")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByTestId("items").textContent).toBe("51,52,53");
  expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(<List count={10} />);
  expect(screen.getByText("Showing 1–10 of 10")).toBeTruthy();
  expect(screen.getByText("Page 1 of 1")).toBeTruthy();
  view.rerender(<List count={0} />);
  expect(screen.getByText("No records")).toBeTruthy();
});
