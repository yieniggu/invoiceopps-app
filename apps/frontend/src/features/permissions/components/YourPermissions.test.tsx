import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { NO_PERMISSIONS } from "../types";
import { YourPermissions } from "./YourPermissions";

afterEach(cleanup);

const rows = () => {
  const section = screen.getByRole("region", { name: "Tus permisos" });
  return within(section)
    .getAllByRole("term")
    .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
};

describe("YourPermissions («Tus permisos», AC-15)", () => {
  it("lists the six flags of the scope with Sí or No, write implying read", () => {
    render(
      <YourPermissions
        scope="group"
        viewer="member"
        permissions={{
          ...NO_PERMISSIONS,
          readInvoices: true,
          deleteOwnInvoices: true,
          deployModels: true,
        }}
      />,
    );
    expect(rows()).toEqual([
      ["Leer facturas", "Sí"],
      ["Crear facturas", "No"],
      ["Eliminar facturas propias", "Sí"],
      ["Eliminar facturas de otros", "No"],
      ["Ver modelos", "Sí"],
      ["Escribir y desplegar modelos", "Sí"],
    ]);
    // A plain member sees no administrator note.
    expect(screen.queryByText(/administrador/)).toBeNull();
  });

  it("states the ADMIN's read-only access once, above its own flags", () => {
    render(
      <YourPermissions
        scope="organization"
        viewer="admin"
        permissions={NO_PERMISSIONS}
      />,
    );
    expect(
      screen.getByText(
        "Como administrador ves todas las facturas y espacios de MLflow de la organización y de sus grupos. Crear, eliminar y escribir dependen de estos permisos.",
      ),
    ).toBeTruthy();
    expect(rows().every(([, value]) => value === "No")).toBe(true);
  });

  it("tells an ADMIN who is not a member of the group that it sees it read-only", () => {
    render(
      <YourPermissions
        scope="group"
        viewer="admin"
        permissions={undefined}
        member={false}
      />,
    );
    expect(
      screen.getByText(/No eres miembro de este grupo: como administrador/),
    ).toBeTruthy();
    expect(rows()).toHaveLength(6);
    expect(rows().every(([, value]) => value === "No")).toBe(true);
  });

  it("tells the platform administrator without a membership that it only reads invoices", () => {
    render(
      <YourPermissions
        scope="organization"
        viewer="platform"
        permissions={undefined}
      />,
    );
    expect(
      screen.getByText(/administrador de la plataforma ves todas las facturas/),
    ).toBeTruthy();
  });
});
