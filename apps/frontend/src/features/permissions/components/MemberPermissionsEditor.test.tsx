import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NO_PERMISSIONS, type InvoicePermissions } from "../types";
import { MemberPermissionsEditor } from "./MemberPermissionsEditor";

afterEach(cleanup);

function setup(value: InvoicePermissions) {
  const onChange = vi.fn();
  render(
    <MemberPermissionsEditor
      memberName="Ada"
      level="organization"
      value={value}
      onChange={onChange}
    />,
  );
  return onChange;
}

describe("«Marcar todos» and «Desmarcar todos» (CR-550)", () => {
  it("marks the four invoice flags and leaves deployModels on", () => {
    const onChange = setup({ ...NO_PERMISSIONS, deployModels: true });
    fireEvent.click(screen.getByRole("button", { name: "Marcar todos" }));
    expect(onChange).toHaveBeenCalledWith({
      readInvoices: true,
      createInvoices: true,
      deleteOwnInvoices: true,
      deleteOthersInvoices: true,
      deployModels: true,
      readModels: false,
    });
  });

  it("marks the four invoice flags and leaves deployModels off", () => {
    const onChange = setup(NO_PERMISSIONS);
    fireEvent.click(screen.getByRole("button", { name: "Marcar todos" }));
    expect(onChange.mock.calls[0]![0].deployModels).toBe(false);
  });

  it("clears the invoice flags and keeps deployModels as it was", () => {
    const onChange = setup({
      readInvoices: true,
      createInvoices: true,
      deleteOwnInvoices: true,
      deleteOthersInvoices: true,
      deployModels: true,
      readModels: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "Desmarcar todos" }));
    expect(onChange).toHaveBeenCalledWith({
      ...NO_PERMISSIONS,
      deployModels: true,
    });
  });
});

describe("models toggles (MLOPS-08 AC-09)", () => {
  it("labels the read toggle «Ver modelos» and the write toggle «Escribir y desplegar modelos»", () => {
    setup(NO_PERMISSIONS);
    expect(screen.getByRole("button", { name: "Ver modelos" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Escribir y desplegar modelos" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Desplegar modelos" }),
    ).toBeNull();
  });

  it("toggles only readModels from «Ver modelos» and only deployModels from the write toggle", () => {
    const onChange = setup(NO_PERMISSIONS);
    fireEvent.click(screen.getByRole("button", { name: "Ver modelos" }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...NO_PERMISSIONS,
      readModels: true,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Escribir y desplegar modelos" }),
    );
    expect(onChange).toHaveBeenLastCalledWith({
      ...NO_PERMISSIONS,
      deployModels: true,
    });
  });

  it("reflects the stored flags in aria-pressed", () => {
    setup({ ...NO_PERMISSIONS, readModels: true });
    expect(
      screen
        .getByRole("button", { name: "Ver modelos" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "Escribir y desplegar modelos" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it.each([true, false])(
    "«Marcar todos» and «Desmarcar todos» leave readModels as it was (%s)",
    (readModels) => {
      const onChange = setup({ ...NO_PERMISSIONS, readModels });
      fireEvent.click(screen.getByRole("button", { name: "Marcar todos" }));
      expect(onChange.mock.calls[0]![0].readModels).toBe(readModels);
      fireEvent.click(screen.getByRole("button", { name: "Desmarcar todos" }));
      expect(onChange.mock.calls[1]![0].readModels).toBe(readModels);
    },
  );
});

describe("«Ver modelos» implied by write (CR-005)", () => {
  const readToggle = () => screen.getByRole("button", { name: "Ver modelos" });

  it("shows read as on and locked, with a described helper, while write is on", () => {
    const onChange = setup({ ...NO_PERMISSIONS, deployModels: true });
    const toggle = readToggle();
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    const helper = document.getElementById(
      toggle.getAttribute("aria-describedby") ?? "",
    );
    expect(helper?.textContent).toBe(
      "Incluido en Escribir y desplegar modelos",
    );
    fireEvent.click(toggle);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaves the stored readModels value alone while it is implied", () => {
    const onChange = setup({ ...NO_PERMISSIONS, deployModels: true });
    fireEvent.click(screen.getByRole("button", { name: "Marcar todos" }));
    expect(onChange.mock.calls[0]![0]).toMatchObject({
      deployModels: true,
      readModels: false,
    });
  });

  it("is an ordinary toggle without write: off, enabled and without helper", () => {
    const onChange = setup(NO_PERMISSIONS);
    const toggle = readToggle();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-disabled")).toBeNull();
    expect(toggle.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText(/Incluido en/)).toBeNull();
    fireEvent.click(toggle);
    expect(onChange.mock.calls[0]![0].readModels).toBe(true);
  });
});
