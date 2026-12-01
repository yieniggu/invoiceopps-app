import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderApp } from "./test/renderApp";
import {
  deferred,
  errorResponse,
  groupMembershipsPage,
  jsonResponse,
  membership,
  mockTransport,
  pagedList,
  profileFixture,
  usersPage,
} from "./test/transport";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const none = {
  readInvoices: false,
  createInvoices: false,
  deleteOwnInvoices: false,
  deleteOthersInvoices: false,
  deployModels: false,
  readModels: false,
};
const accounting = {
  id: "00000000-0000-4000-a000-000000000097",
  organizationId: "00000000-0000-4000-9000-000000000001",
  name: "Contabilidad",
  description: null,
};
const sales = {
  id: "00000000-0000-4000-a000-000000000098",
  organizationId: "00000000-0000-4000-9000-000000000001",
  name: "Ventas",
  description: "Equipo comercial",
};
const southGroup = {
  id: "00000000-0000-4000-a000-000000000099",
  organizationId: "00000000-0000-4000-9000-000000000002",
  name: "Operaciones",
  description: null,
};
const north = {
  id: "00000000-0000-4000-9000-000000000001",
  name: "Academia Norte",
};
const south = {
  id: "00000000-0000-4000-9000-000000000002",
  name: "Instituto Sur",
};
// The profile carries what each group membership effectively allows; the
// group catalogue itself carries no permissions (v2).
const admin = profileFixture({
  memberships: [
    membership(north, "ADMIN", {
      groups: [
        {
          group: { id: "00000000-0000-4000-a000-000000000098", name: "Ventas" },
          effective: { ...none, readInvoices: true },
        },
      ],
    }),
    membership(south, "ADMIN", {
      groups: [
        {
          group: {
            id: "00000000-0000-4000-a000-000000000099",
            name: "Operaciones",
          },
        },
      ],
    }),
  ],
});
const carlaInGroup = (
  permissions = none,
  groupId = "00000000-0000-4000-a000-000000000097",
) => ({
  userId: "00000000-0000-4000-8000-000000000003",
  groupId,
  organizationId: "00000000-0000-4000-9000-000000000001",
  permissions,
  user: orgUsers[1],
});
const orgUsers = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Ada Lovelace",
    rut: "123456785",
    role: "ADMIN",
  },
  {
    id: "00000000-0000-4000-8000-000000000003",
    name: "Carla Soto",
    rut: "190347907",
    role: "USER",
  },
];

function baseRoutes(groups: unknown[] = [accounting, sales]) {
  return {
    "GET /api/v1/auth/profile": () => jsonResponse({ profile: admin }),
    "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
    "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
      () => jsonResponse({ groups }),
    "GET /api/v1/organizations/00000000-0000-4000-9000-000000000002/groups":
      () => jsonResponse({ groups: [southGroup] }),
    "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/users":
      () => jsonResponse(usersPage(orgUsers)),
    "GET /api/v1/organizations/00000000-0000-4000-9000-000000000002/users":
      () => jsonResponse(usersPage([])),
  };
}

const DETAIL = "/organizations/00000000-0000-4000-9000-000000000001/groups";
const MEMBERS_A =
  "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups/00000000-0000-4000-a000-000000000097/memberships";
const PUT_CARLA =
  "PUT /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups/00000000-0000-4000-a000-000000000097/memberships/00000000-0000-4000-8000-000000000003/permissions";
const BULK_PUT =
  "PUT /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups/00000000-0000-4000-a000-000000000097/memberships/permissions";
const BULK_POST =
  "POST /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups/00000000-0000-4000-a000-000000000097/memberships/bulk";
const adaInGroup = (permissions = none) => ({
  userId: "00000000-0000-4000-8000-000000000001",
  groupId: "00000000-0000-4000-a000-000000000097",
  organizationId: "00000000-0000-4000-9000-000000000001",
  permissions,
  user: orgUsers[0],
});

describe("group list and creation (AC-11)", () => {
  it("creates a group with name and optional description only and goes on to add its members", async () => {
    const groups = [accounting, sales];
    const transport = mockTransport({
      ...baseRoutes(groups),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups/00000000-0000-4000-a000-000000000110/memberships":
        () => jsonResponse(groupMembershipsPage([])),
      "POST /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => {
          const created = {
            ...accounting,
            id: "00000000-0000-4000-a000-000000000110",
            name: "Cobranza",
          };
          groups.push(created);
          return jsonResponse({ group: created }, 201);
        },
    });
    renderApp({ route: `${DETAIL}/new` });
    // The form asks for the name and the description, never for people.
    expect(await screen.findByLabelText("Nombre del grupo")).toBeTruthy();
    expect(screen.getByLabelText("Descripción (opcional)")).toBeTruthy();
    expect(screen.queryByText(/Miembros iniciales/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Nombre del grupo"), {
      target: { value: "Cobranza" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Crear grupo" }));
    // Success lands on the add-members screen of the new group.
    await screen.findByText("Grupo creado. Agrega a sus miembros.");
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Agregar miembros al grupo",
      }),
    ).toBeTruthy();
    expect(window.location.pathname).toBe(
      `${DETAIL}/00000000-0000-4000-a000-000000000110/members/new`,
    );
    expect(
      transport.calls(
        "POST /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups",
      )[0].body,
    ).toEqual({
      name: "Cobranza",
    });
    // No member was chosen: no further write is made.
    expect(
      transport.requests.filter(
        ({ method, path }) =>
          method !== "GET" &&
          path !==
            "/api/v1/organizations/00000000-0000-4000-9000-000000000001/groups",
      ),
    ).toEqual([]);
    // The list is read after the write, so the new group is what the screen shows.
    const post = transport.requests.findIndex(
      ({ method }) => method === "POST",
    );
    const reread = transport.requests.findIndex(
      ({ method, path }, index) =>
        index > post &&
        method === "GET" &&
        path ===
          "/api/v1/organizations/00000000-0000-4000-9000-000000000001/groups",
    );
    expect(reread).toBeGreaterThan(post);
  });

  it("lists the groups of an organization as cards with Ver grupo and no workspace button", async () => {
    mockTransport(baseRoutes());
    renderApp({ route: DETAIL });
    expect(await screen.findByText("Contabilidad")).toBeTruthy();
    expect(screen.getByText("Equipo comercial")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Ver grupo Contabilidad" }),
    ).toHaveProperty(
      "href",
      expect.stringContaining(`${DETAIL}/00000000-0000-4000-a000-000000000097`),
    );
    expect(screen.getByRole("link", { name: "Ver grupo Ventas" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Trabajar con/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Crear grupo" })).toBeTruthy();
  });

  it("shows only own groups and no administration controls to a regular member", async () => {
    const member = profileFixture({
      memberships: [
        membership(north, "USER", {
          groups: [
            {
              group: {
                id: "00000000-0000-4000-a000-000000000098",
                name: "Ventas",
              },
              effective: { ...none, readInvoices: true },
            },
          ],
        }),
      ],
    });
    mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: member }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: [sales] }),
    });
    renderApp({ route: "/groups" });
    expect(await screen.findByText("Ventas")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Crear grupo/ })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Guardar permisos/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Trabajar con/ })).toBeNull();
    // The human summary of my effective flags (from the profile) replaces raw flags.
    expect(screen.getByText("Puede leer facturas")).toBeTruthy();
  });

  it("lists my groups per organization with a human summary of permissions and a link to each group", async () => {
    mockTransport(baseRoutes());
    renderApp({ route: "/groups" });
    expect(await screen.findByText("Contabilidad")).toBeTruthy();
    // Only groups I belong to show what I can do: Ventas reads, Operaciones
    // grants nothing, and Contabilidad (not mine) shows no summary at all.
    expect(await screen.findByText("Operaciones")).toBeTruthy();
    expect(screen.getAllByText("Sin permisos sobre facturas")).toHaveLength(1);
    expect(screen.getAllByText("Puede leer facturas")).toHaveLength(1);
    expect(screen.getAllByRole("link", { name: /^Ver grupo / })).toHaveLength(
      3,
    );
    expect(screen.queryByRole("button", { name: /Trabajar con/ })).toBeNull();
    // ADMIN of both organizations: one create action per section.
    expect(
      screen.getByRole("link", { name: "Crear grupo en Academia Norte" }),
    ).toHaveProperty(
      "href",
      expect.stringContaining(
        "/organizations/00000000-0000-4000-9000-000000000001/groups/new",
      ),
    );
    expect(
      screen.getByRole("link", { name: "Crear grupo en Instituto Sur" }),
    ).toBeTruthy();
  });
});

describe("group summary and members table", () => {
  it("shows an ADMIN the group data, the member count and the way to the members", async () => {
    mockTransport({
      ...baseRoutes(),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups/00000000-0000-4000-a000-000000000098/memberships":
        () =>
          jsonResponse(
            groupMembershipsPage([
              carlaInGroup({ ...none }, "00000000-0000-4000-a000-000000000098"),
            ]),
          ),
    });
    renderApp({ route: `${DETAIL}/00000000-0000-4000-a000-000000000098` });
    await screen.findByRole("heading", { level: 1, name: "Ventas" });
    expect(await screen.findByText("Equipo comercial")).toBeTruthy();
    const summary = screen.getByRole("region", { name: "Resumen" });
    expect(summary.textContent).toContain("Miembros1");
    expect(screen.getByRole("link", { name: "Miembros" })).toHaveProperty(
      "href",
      expect.stringContaining(
        `${DETAIL}/00000000-0000-4000-a000-000000000098/members`,
      ),
    );
    // Name and description are read-only text: there is no form to edit them.
    expect(screen.queryByLabelText("Nombre del grupo")).toBeNull();
    expect(
      screen.queryByRole("group", { name: "Permisos sobre facturas" }),
    ).toBeNull();
  });

  it("shows a regular member their effective permissions read-only and no member controls", async () => {
    const member = profileFixture({
      memberships: [
        membership(north, "USER", {
          groups: [
            {
              group: {
                id: "00000000-0000-4000-a000-000000000098",
                name: "Ventas",
              },
              effective: { ...none, readInvoices: true },
            },
          ],
        }),
      ],
    });
    const transport = mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: member }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: [sales] }),
    });
    renderApp({ route: `${DETAIL}/00000000-0000-4000-a000-000000000098` });
    await screen.findByRole("heading", { level: 1, name: "Ventas" });
    expect(
      screen.getByText(
        "El grupo y lo que puedes hacer en él por pertenecer a él.",
      ),
    ).toBeTruthy();
    // Presentation only: «Tus permisos» lists the six group flags from the
    // profile, never editable flags (AC-15).
    const mine = screen.getByRole("region", { name: "Tus permisos" });
    expect(
      within(mine)
        .getAllByRole("term")
        .map((term) => [
          term.textContent,
          term.nextElementSibling?.textContent,
        ]),
    ).toEqual([
      ["Leer facturas", "Sí"],
      ["Crear facturas", "No"],
      ["Eliminar facturas propias", "No"],
      ["Eliminar facturas de otros", "No"],
      ["Ver modelos", "No"],
      ["Escribir y desplegar modelos", "No"],
    ]);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("group", { name: /Permisos/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Guardar/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "Miembros" })).toBeNull();
    // A USER never reads the member lists: no extra requests.
    expect(
      transport.requests.filter(({ path }) =>
        /\/(memberships|users)$/.test(path),
      ),
    ).toEqual([]);
  });

  it("describes the group neutrally when the viewer is not a member of it", async () => {
    const outsider = profileFixture({
      memberships: [membership(north, "USER")],
    });
    mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: outsider }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: [sales] }),
    });
    renderApp({ route: `${DETAIL}/00000000-0000-4000-a000-000000000098` });
    await screen.findByRole("heading", { level: 1, name: "Ventas" });
    expect(screen.getByText("Resumen del grupo.")).toBeTruthy();
    expect(screen.queryByText(/por pertenecer a él/)).toBeNull();
  });

  it("shows a platform administrator who is a plain member its group flags without the platform note (CR-903)", async () => {
    const member = profileFixture({
      isPlatformAdministrator: true,
      memberships: [
        membership(north, "USER", {
          groups: [
            { group: sales, effective: { ...none, readInvoices: true } },
          ],
        }),
      ],
    });
    mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: member }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: [sales] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups/00000000-0000-4000-a000-000000000098/memberships":
        () => jsonResponse(groupMembershipsPage([])),
    });
    renderApp({ route: `${DETAIL}/00000000-0000-4000-a000-000000000098` });
    const mine = await screen.findByRole("region", { name: "Tus permisos" });
    expect(
      within(mine).queryByText(/administrador de la plataforma/),
    ).toBeNull();
    expect(within(mine).getByText("Sí")).toBeTruthy();
  });

  it("denies the members screen to a regular member without reading the list", async () => {
    const member = profileFixture({
      memberships: [membership(north, "USER")],
    });
    const transport = mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: member }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: [sales] }),
    });
    renderApp({
      route: `${DETAIL}/00000000-0000-4000-a000-000000000098/members`,
    });
    expect(
      await screen.findByText(
        "Solo los administradores de la organización pueden ver a los miembros de un grupo.",
      ),
    ).toBeTruthy();
    expect(
      transport.requests.filter(({ path }) => /\/memberships$/.test(path)),
    ).toEqual([]);
  });

  it("says a group the person cannot see was not found", async () => {
    mockTransport(baseRoutes());
    renderApp({ route: `${DETAIL}/group-zzz` });
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Página no encontrada",
      }),
    ).toBeTruthy();
  });

  it("lists the members with their permission summary and selects them for a bulk edit", async () => {
    mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () =>
        jsonResponse(
          groupMembershipsPage([
            carlaInGroup({ ...none, readInvoices: true, createInvoices: true }),
            adaInGroup(),
          ]),
        ),
    });
    renderApp({
      route: `${DETAIL}/00000000-0000-4000-a000-000000000097/members`,
    });
    const carlaRow = (await screen.findByText("Carla Soto")).closest(
      "tr",
    ) as HTMLElement;
    expect(within(carlaRow).getByText("19.034.790-7")).toBeTruthy();
    expect(within(carlaRow).getByText("2 de 4 permisos")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Carla Soto" })).toHaveProperty(
      "href",
      expect.stringContaining(
        `${DETAIL}/00000000-0000-4000-a000-000000000097/members/00000000-0000-4000-8000-000000000003`,
      ),
    );
    const bulk = screen.getByRole("button", {
      name: "Editar permisos en bloque",
    });
    expect(bulk).toHaveProperty("disabled", true);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Seleccionar a Carla Soto" }),
    );
    expect(bulk).toHaveProperty("disabled", false);
    expect(
      screen.getByText("1 persona seleccionada en esta página."),
    ).toBeTruthy();
    // "Seleccionar todos" selects everyone and clears again.
    const all = screen.getByRole("checkbox", {
      name: "Seleccionar todos en esta página",
    });
    fireEvent.click(all);
    expect(
      screen.getByText("2 personas seleccionadas en esta página."),
    ).toBeTruthy();
    fireEvent.click(all);
    expect(bulk).toHaveProperty("disabled", true);
    fireEvent.click(all);
    fireEvent.click(bulk);
    await screen.findByRole("heading", {
      level: 1,
      name: "Editar permisos en bloque",
    });
    expect(window.location.pathname).toBe(
      `${DETAIL}/00000000-0000-4000-a000-000000000097/members/permissions`,
    );
    expect(window.location.search).toBe(
      "?userIds=00000000-0000-4000-8000-000000000003,00000000-0000-4000-8000-000000000001",
    );
  });
});

describe("group member permissions editor (v2)", () => {
  const EDITOR = "Permisos en el grupo «Contabilidad» — Carla Soto";

  it("offers four independent labelled toggles per member, off by default", async () => {
    mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () => jsonResponse(groupMembershipsPage([carlaInGroup()])),
    });
    renderApp({
      route: `${DETAIL}/00000000-0000-4000-a000-000000000097/members/00000000-0000-4000-8000-000000000003`,
    });
    const editor = await screen.findByRole("group", { name: EDITOR });
    const pressed = (label: string) =>
      within(editor)
        .getByRole("button", { name: label })
        .getAttribute("aria-pressed");
    for (const label of [
      "Leer facturas",
      "Crear facturas",
      "Eliminar facturas propias",
      "Eliminar facturas de otros",
    ])
      expect(pressed(label)).toBe("false");
    // Toggling one flag does not imply any other.
    fireEvent.click(
      within(editor).getByRole("button", {
        name: "Eliminar facturas de otros",
      }),
    );
    expect(pressed("Eliminar facturas de otros")).toBe("true");
    expect(pressed("Eliminar facturas propias")).toBe("false");
  });

  it("shows the saved flags of the member", async () => {
    mockTransport({
      ...baseRoutes(),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups/00000000-0000-4000-a000-000000000098/memberships":
        () =>
          jsonResponse(
            groupMembershipsPage([
              carlaInGroup(
                { ...none, readInvoices: true },
                "00000000-0000-4000-a000-000000000098",
              ),
            ]),
          ),
    });
    renderApp({
      route: `${DETAIL}/00000000-0000-4000-a000-000000000098/members/00000000-0000-4000-8000-000000000003`,
    });
    const editor = await screen.findByRole("group", {
      name: "Permisos en el grupo «Ventas» — Carla Soto",
    });
    expect(
      within(editor)
        .getByRole("button", { name: "Leer facturas" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("PUTs all four flags and invalidates only the profile, this group's memberships and this organization's memberships", async () => {
    const transport = mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () => jsonResponse(groupMembershipsPage([carlaInGroup()])),
      [PUT_CARLA]: () => jsonResponse({ membership: carlaInGroup() }),
    });
    const { store } = renderApp({
      route: `${DETAIL}/00000000-0000-4000-a000-000000000097/members/00000000-0000-4000-8000-000000000003`,
    });
    const editor = await screen.findByRole("group", { name: EDITOR });
    const client = store.getSnapshot().client;
    // Seeded neighbours: the organization's people, another group, another org.
    client.setQueryData(
      [
        "identity",
        "00000000-0000-4000-8000-000000000001",
        "org",
        "00000000-0000-4000-9000-000000000001",
        "memberships",
      ],
      [],
    );
    client.setQueryData(
      [
        "identity",
        "00000000-0000-4000-8000-000000000001",
        "org",
        "00000000-0000-4000-9000-000000000001",
        "group",
        "00000000-0000-4000-a000-000000000098",
        "memberships",
      ],
      [],
    );
    client.setQueryData(
      [
        "identity",
        "00000000-0000-4000-8000-000000000001",
        "org",
        "00000000-0000-4000-9000-000000000002",
        "memberships",
      ],
      [],
    );
    const before = {
      groupsNorth: transport.calls(
        "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups",
      ).length,
      membersA: transport.calls(MEMBERS_A).length,
      profile: transport.calls("GET /api/v1/auth/profile").length,
    };

    const save = screen.getByRole("button", {
      name: "Guardar permisos de Carla Soto",
    });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.click(
      within(editor).getByRole("button", { name: "Crear facturas" }),
    );
    fireEvent.click(
      within(editor).getByRole("button", { name: "Eliminar facturas propias" }),
    );
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);
    await screen.findByText("Permisos guardados");

    expect(transport.calls(PUT_CARLA)[0].body).toEqual({
      permissions: {
        readInvoices: false,
        createInvoices: true,
        deleteOwnInvoices: true,
        deleteOthersInvoices: false,
        deployModels: false,
        readModels: false,
      },
    });
    await waitFor(() =>
      expect(transport.calls(MEMBERS_A)).toHaveLength(before.membersA + 1),
    );
    await waitFor(() =>
      expect(transport.calls("GET /api/v1/auth/profile")).toHaveLength(
        before.profile + 1,
      ),
    );
    const stale = (key: string[]) => client.getQueryState(key)?.isInvalidated;
    expect(
      stale([
        "identity",
        "00000000-0000-4000-8000-000000000001",
        "org",
        "00000000-0000-4000-9000-000000000001",
        "memberships",
      ]),
    ).toBe(true);
    // Untouched: another group, another organization, the group catalogue.
    expect(
      stale([
        "identity",
        "00000000-0000-4000-8000-000000000001",
        "org",
        "00000000-0000-4000-9000-000000000001",
        "group",
        "00000000-0000-4000-a000-000000000098",
        "memberships",
      ]),
    ).toBe(false);
    expect(
      stale([
        "identity",
        "00000000-0000-4000-8000-000000000001",
        "org",
        "00000000-0000-4000-9000-000000000002",
        "memberships",
      ]),
    ).toBe(false);
    expect(
      transport.calls(
        "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups",
      ),
    ).toHaveLength(before.groupsNorth);
    expect(
      transport.calls(
        "GET /api/v1/organizations/00000000-0000-4000-9000-000000000002/groups",
      ),
    ).toHaveLength(0);
  });

  it("explains a rejected permission change without losing the draft", async () => {
    mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () => jsonResponse(groupMembershipsPage([carlaInGroup()])),
      [PUT_CARLA]: () => errorResponse(403, "FORBIDDEN"),
    });
    renderApp({
      route: `${DETAIL}/00000000-0000-4000-a000-000000000097/members/00000000-0000-4000-8000-000000000003`,
    });
    const editor = await screen.findByRole("group", { name: EDITOR });
    fireEvent.click(
      within(editor).getByRole("button", { name: "Leer facturas" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Guardar permisos de Carla Soto" }),
    );
    expect(
      await screen.findByText("No tienes permiso para realizar esta acción."),
    ).toBeTruthy();
    expect(
      within(editor)
        .getByRole("button", { name: "Leer facturas" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("removes the member from the group after a confirmation and goes back to the members", async () => {
    let memberships = [carlaInGroup(), adaInGroup()];
    const transport = mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () => jsonResponse({ memberships }),
      "DELETE /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups/00000000-0000-4000-a000-000000000097/memberships/00000000-0000-4000-8000-000000000003":
        () => {
          memberships = memberships.filter(
            (entry) => entry.userId !== "00000000-0000-4000-8000-000000000003",
          );
          return new Response(null, { status: 204 });
        },
    });
    renderApp({
      route: `${DETAIL}/00000000-0000-4000-a000-000000000097/members/00000000-0000-4000-8000-000000000003`,
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Quitar a Carla Soto del grupo",
      }),
    );
    // Nothing is sent until the removal is confirmed.
    expect(
      transport.calls(
        "DELETE /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups/00000000-0000-4000-a000-000000000097/memberships/00000000-0000-4000-8000-000000000003",
      ),
    ).toHaveLength(0);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirmar quitar a Carla Soto" }),
    );
    expect(
      await screen.findByText("Se quitó a Carla Soto del grupo."),
    ).toBeTruthy();
    expect(window.location.pathname).toBe(
      `${DETAIL}/00000000-0000-4000-a000-000000000097/members`,
    );
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Carla Soto" })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: "Ada Lovelace" })).toBeTruthy();
  });
});

describe("bulk group permissions", () => {
  const bulkRoute = `${DETAIL}/00000000-0000-4000-a000-000000000097/members/permissions?userIds=00000000-0000-4000-8000-000000000003,00000000-0000-4000-8000-000000000001`;

  it("sets the same four flags on the selected members and goes back with a status message", async () => {
    const transport = mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () =>
        jsonResponse(groupMembershipsPage([carlaInGroup(), adaInGroup()])),
      [BULK_PUT]: () =>
        jsonResponse({ memberships: [carlaInGroup(), adaInGroup()] }),
    });
    renderApp({ route: bulkRoute });
    await screen.findByText("Carla Soto");
    expect(screen.getByText("Ada Lovelace")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Marcar todos" }));
    fireEvent.click(screen.getByRole("button", { name: "Desmarcar todos" }));
    fireEvent.click(screen.getByRole("button", { name: "Leer facturas" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Aplicar a 2 miembros" }),
    );
    await screen.findByText("Permisos actualizados para 2 miembros.");
    expect(transport.calls(BULK_PUT)[0].body).toEqual({
      userIds: [
        "00000000-0000-4000-8000-000000000003",
        "00000000-0000-4000-8000-000000000001",
      ],
      permissions: {
        readInvoices: true,
        createInvoices: false,
        deleteOwnInvoices: false,
        deleteOthersInvoices: false,
      },
    });
    expect(window.location.pathname).toBe(
      `${DETAIL}/00000000-0000-4000-a000-000000000097/members`,
    );
  });

  it("starts from the flags everybody shares and says when they differ", async () => {
    mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () =>
        jsonResponse(
          groupMembershipsPage([
            carlaInGroup({ ...none, createInvoices: true }),
            adaInGroup({ ...none, createInvoices: true }),
          ]),
        ),
    });
    const { unmount } = renderApp({ route: bulkRoute });
    await screen.findByText("Carla Soto");
    expect(
      screen
        .getByRole("button", { name: "Crear facturas" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByText(/permisos distintos/)).toBeNull();
    unmount();
    cleanup();
    mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () =>
        jsonResponse(
          groupMembershipsPage([
            carlaInGroup({ ...none, createInvoices: true }),
            adaInGroup(),
          ]),
        ),
    });
    renderApp({ route: bulkRoute });
    await screen.findByText("Carla Soto");
    expect(screen.getByText(/permisos distintos/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Crear facturas" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("keeps the person on the screen with the draft when the server rejects the batch", async () => {
    mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () =>
        jsonResponse(groupMembershipsPage([carlaInGroup(), adaInGroup()])),
      [BULK_PUT]: () => errorResponse(404, "NOT_FOUND"),
    });
    renderApp({ route: bulkRoute });
    await screen.findByText("Carla Soto");
    fireEvent.click(screen.getByRole("button", { name: "Leer facturas" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Aplicar a 2 miembros" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "No se encontró el recurso solicitado.",
    );
    expect(window.location.pathname).toBe(
      `${DETAIL}/00000000-0000-4000-a000-000000000097/members/permissions`,
    );
    expect(
      screen
        .getByRole("button", { name: "Leer facturas" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("leaves out selected people who are no longer in the group and asks for a selection when there is none", async () => {
    mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () => jsonResponse(groupMembershipsPage([carlaInGroup()])),
    });
    renderApp({
      route: `${DETAIL}/00000000-0000-4000-a000-000000000097/members/permissions?userIds=00000000-0000-4000-8000-000000000003,00000000-0000-4000-8000-000000000099`,
    });
    await screen.findByText("Carla Soto");
    expect(
      screen.getByText(
        "1 persona de la selección ya no está disponible y se omitió.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Aplicar a 1 miembro" }),
    ).toBeTruthy();
    cleanup();
    mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () => jsonResponse(groupMembershipsPage([carlaInGroup()])),
    });
    renderApp({
      route: `${DETAIL}/00000000-0000-4000-a000-000000000097/members/permissions`,
    });
    expect(
      (await screen.findByText("No hay personas seleccionadas.")).getAttribute(
        "role",
      ),
    ).toBe("alert");
  });
});

describe("adding members to a group", () => {
  const NEW_MEMBERS = `${DETAIL}/00000000-0000-4000-a000-000000000097/members/new`;
  const withExtra = [
    ...orgUsers,
    {
      id: "00000000-0000-4000-8000-000000000005",
      name: "Diego Peña",
      rut: "111111111",
      role: "USER",
    },
  ];
  // The organization's people page and search like the real server: a fragment
  // of the name (any case, accents as typed) or of the RUT without dots/dash.
  const routes = () => ({
    ...baseRoutes(),
    "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/users":
      pagedList("users", withExtra, ({ id }) => id, {
        matches: (user, text) =>
          user.name.toLowerCase().includes(text.toLowerCase()) ||
          user.rut.includes(text.replace(/[.\-\s]/g, "")),
      }),
    [MEMBERS_A]: pagedList(
      "memberships",
      [carlaInGroup()],
      ({ userId }) => userId,
    ),
  });

  it("offers only the organization members who are not in the group yet, searched by name or RUT on the server", async () => {
    mockTransport(routes());
    renderApp({ route: NEW_MEMBERS });
    expect(
      await screen.findByRole("checkbox", { name: /Ada Lovelace/ }),
    ).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /Diego Peña/ })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /Carla Soto/ })).toBeNull();
    const search = () => screen.getByLabelText("Buscar por nombre o RUT");
    const submit = () =>
      fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
    fireEvent.change(search(), { target: { value: "Diego" } });
    submit();
    await screen.findByRole("checkbox", { name: /Diego Peña/ });
    expect(screen.queryByRole("checkbox", { name: /Ada Lovelace/ })).toBeNull();
    // A RUT matches with any spelling of dots and dash.
    fireEvent.change(search(), { target: { value: "12.345.678-5" } });
    submit();
    await screen.findByRole("checkbox", { name: /Ada Lovelace/ });
    expect(screen.queryByRole("checkbox", { name: /Diego Peña/ })).toBeNull();
    fireEvent.change(search(), { target: { value: "zzz" } });
    submit();
    expect(
      await screen.findByText("Ninguna persona coincide con la búsqueda."),
    ).toBeTruthy();
  });

  it("marks the card of a person picked to be added when the flag is on (AddMembersForm)", async () => {
    mockTransport(routes());
    renderApp({ route: NEW_MEMBERS });
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Ada Lovelace/ }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "1 persona seleccionada · Ajustar permisos",
      }),
    );
    const card = screen.getByRole("region", { name: "Ada Lovelace" });
    fireEvent.click(within(card).getByRole("button", { name: "Ada Lovelace" }));
    expect(
      within(card).queryByRole("img", { name: "Escribe y despliega modelos" }),
    ).toBeNull();
    expect(within(card).queryByRole("img", { name: "Ve modelos" })).toBeNull();
    // Read first: once write is on, the read toggle is locked as implied.
    fireEvent.click(within(card).getByRole("button", { name: "Ver modelos" }));
    fireEvent.click(
      within(card).getByRole("button", {
        name: "Escribir y desplegar modelos",
      }),
    );
    // Folded summary and the live line both carry them.
    expect(
      within(card).getAllByRole("img", { name: "Escribe y despliega modelos" })
        .length,
    ).toBeGreaterThan(0);
    expect(
      within(card).getAllByRole("img", { name: "Ve modelos" }).length,
    ).toBeGreaterThan(0);
  });

  it("adds everybody in one atomic request, each with their own permissions", async () => {
    const transport = mockTransport({
      ...routes(),
      [BULK_POST]: () =>
        jsonResponse({ memberships: [adaInGroup(), adaInGroup()] }, 201),
    });
    renderApp({ route: NEW_MEMBERS });
    // Both rows of the page, not just the first one that rendered.
    await screen.findByRole("checkbox", { name: /Ada Lovelace/ });
    await screen.findByRole("checkbox", { name: /Diego Peña/ });
    const submit = await screen.findByRole("button", {
      name: "Agregar personas al grupo",
    });
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Seleccionar todos en esta página",
      }),
    );
    expect(await screen.findByText("2 personas seleccionadas.")).toBeTruthy();
    // The picked people live in a block that is folded until asked for.
    expect(screen.queryByRole("region", { name: "Ada Lovelace" })).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "2 personas seleccionadas · Ajustar permisos",
      }),
    );
    // Each chosen person gets a card with a one-line summary and an editor.
    const adaCard = await screen.findByRole("region", {
      name: "Ada Lovelace",
    });
    fireEvent.click(
      await within(adaCard).findByRole("button", { name: "Ada Lovelace" }),
    );
    fireEvent.click(
      await within(adaCard).findByRole("button", { name: "Leer facturas" }),
    );
    expect(await within(adaCard).findByText("1 de 4 permisos")).toBeTruthy();
    // The same permissions can be copied to everybody selected.
    const shared = await screen.findByRole("region", {
      name: "Aplicar los mismos permisos a todos",
    });
    fireEvent.click(
      within(shared).getByRole("button", { name: "Crear facturas" }),
    );
    fireEvent.click(
      within(shared).getByRole("button", {
        name: "Aplicar a todos los seleccionados",
      }),
    );
    const diegoCard = await screen.findByRole("region", {
      name: "Diego Peña",
    });
    expect(
      await within(diegoCard).findAllByText("1 de 4 permisos"),
    ).not.toHaveLength(0);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Agregar 2 personas al grupo",
      }),
    );
    await screen.findByText("2 personas agregadas al grupo.");
    expect(window.location.pathname).toBe(
      `${DETAIL}/00000000-0000-4000-a000-000000000097/members`,
    );
    expect(transport.calls(BULK_POST)).toHaveLength(1);
    expect(transport.calls(BULK_POST)[0].body).toEqual({
      members: [
        {
          userId: "00000000-0000-4000-8000-000000000001",
          permissions: { ...none, createInvoices: true },
        },
        {
          userId: "00000000-0000-4000-8000-000000000005",
          permissions: { ...none, createInvoices: true },
        },
      ],
    });
    // Nothing else was written: no per-person request.
    expect(
      transport.requests.filter(
        ({ method, path }) => method !== "GET" && !path.endsWith("/bulk"),
      ),
    ).toEqual([]);
  });

  it("keeps the list first and the pager last above the folded picked-people block and the submit (CR-344)", async () => {
    mockTransport(routes());
    renderApp({ route: NEW_MEMBERS });
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Ada Lovelace/ }),
    );
    const form = screen.getByRole("form", {
      name: "Personas de la organización",
    });
    const pager = within(form).getByRole("group", { name: "Paginación" });
    const submit = within(form).getByRole("button", {
      name: "Agregar 1 persona al grupo",
    });
    const toggle = within(form).getByRole("button", {
      name: "1 persona seleccionada · Ajustar permisos",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const before = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const list = within(form)
      .getByRole("checkbox", { name: /Ada Lovelace/ })
      .closest("ul")!;
    const heading = within(form).getByRole("heading", {
      level: 2,
      name: "Personas de la organización",
    });
    expect(before(heading, list)).toBe(true);
    expect(before(list, pager)).toBe(true);
    expect(before(pager, toggle)).toBe(true);
    expect(before(toggle, submit)).toBe(true);
    // Folded: no card and no bulk editor are rendered, and the pager's own
    // fieldset is the last thing of the list area.
    expect(within(form).queryByRole("region")).toBeNull();
    const area = pager.closest("fieldset")!;
    expect(area.lastElementChild).toBe(pager);
    // Unfolded: the heading levels stay coherent (h2 > h3).
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      within(form).getByRole("heading", {
        level: 3,
        name: "Aplicar los mismos permisos a todos",
      }),
    ).toBeTruthy();
    expect(
      within(form).getByRole("region", { name: "Ada Lovelace" }),
    ).toBeTruthy();
    expect(before(pager, toggle)).toBe(true);
    const levels = within(form)
      .getAllByRole("heading")
      .map((node) => Number(node.tagName.slice(1)));
    expect(levels[0]).toBe(2);
    expect(levels).toEqual([2, 2, 3, 3]);
    // Folding again keeps the people picked.
    fireEvent.click(toggle);
    expect(within(form).queryByRole("region")).toBeNull();
    expect(screen.getByText("1 persona seleccionada.")).toBeTruthy();
  });

  it("keeps the focused control mounted and focused while the batch is sent, then lands on the alert (CR-348)", async () => {
    const response = deferred<Response>();
    mockTransport({ ...routes(), [BULK_POST]: () => response.promise });
    renderApp({ route: NEW_MEMBERS });
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Ada Lovelace/ }),
    );
    const submit = screen.getByRole("button", {
      name: "Agregar 1 persona al grupo",
    });
    submit.focus();
    fireEvent.click(submit);
    await waitFor(() => expect(submit.getAttribute("aria-busy")).toBe("true"));
    // The same button (label unchanged, spinner over it), still focused, inert
    // but not `disabled`.
    expect(submit.textContent).toBe("Agregar 1 persona al grupo");
    expect(document.activeElement).toBe(submit);
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    expect(submit).toHaveProperty("disabled", false);
    const form = screen.getByRole("form", {
      name: "Personas de la organización",
    });
    expect(form.querySelector("fieldset[disabled]")).toBeNull();
    // Picking or unpicking while pending is ignored.
    const ada = screen.getByRole("checkbox", { name: /Ada Lovelace/ });
    expect(ada.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(ada);
    expect(screen.getByText("1 persona seleccionada.")).toBeTruthy();
    fireEvent.click(submit);
    await act(async () =>
      response.resolve(errorResponse(500, "INTERNAL_ERROR")),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("No se agregó a nadie.");
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });

  it("ignores permission edits while the batch is sent without disabling their controls (CR-348)", async () => {
    const response = deferred<Response>();
    const transport = mockTransport({
      ...routes(),
      [BULK_POST]: () => response.promise,
    });
    renderApp({ route: NEW_MEMBERS });
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Ada Lovelace/ }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "1 persona seleccionada · Ajustar permisos",
      }),
    );
    const shared = screen.getByRole("region", {
      name: "Aplicar los mismos permisos a todos",
    });
    const apply = within(shared).getByRole("button", {
      name: "Aplicar a todos los seleccionados",
    });
    apply.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Agregar 1 persona al grupo" }),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Agregar 1 persona al grupo" })
          .getAttribute("aria-busy"),
      ).toBe("true"),
    );
    expect(apply.getAttribute("aria-disabled")).toBe("true");
    expect(apply).toHaveProperty("disabled", false);
    const create = within(shared).getByRole("button", {
      name: "Crear facturas",
    });
    expect(create.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(create);
    expect(create.getAttribute("aria-pressed")).toBe("false");
    await act(async () =>
      response.resolve(jsonResponse({ memberships: [adaInGroup()] }, 201)),
    );
    await screen.findByText("1 persona agregada al grupo.");
    expect(transport.calls(BULK_POST)).toHaveLength(1);
  });

  it("explains a rejected batch, says nobody was added and keeps the selection for a retry", async () => {
    let attempts = 0;
    const transport = mockTransport({
      ...routes(),
      [BULK_POST]: () => {
        attempts += 1;
        return attempts === 1
          ? errorResponse(409, "ORGANIZATION_MEMBERSHIP_REQUIRED")
          : jsonResponse({ memberships: [] }, 201);
      },
    });
    renderApp({ route: NEW_MEMBERS });
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Ada Lovelace/ }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Agregar 1 persona al grupo" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "La persona debe pertenecer a la organización antes de asignarla a un grupo.",
    );
    expect(alert.textContent).toContain("No se agregó a nadie.");
    expect(window.location.pathname).toBe(NEW_MEMBERS);
    // The same request is simply sent again.
    fireEvent.click(
      screen.getByRole("button", { name: "Agregar 1 persona al grupo" }),
    );
    await screen.findByText("1 persona agregada al grupo.");
    expect(transport.calls(BULK_POST)).toHaveLength(2);
  });

  it("tells when everybody on the page is already in the group", async () => {
    mockTransport({
      ...baseRoutes(),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/users":
        pagedList("users", orgUsers, ({ id }) => id),
      [MEMBERS_A]: pagedList(
        "memberships",
        [carlaInGroup(), adaInGroup()],
        ({ userId }) => userId,
      ),
    });
    renderApp({ route: NEW_MEMBERS });
    expect(
      await screen.findByText(
        "Todas las personas de esta página ya están en el grupo.",
      ),
    ).toBeTruthy();
  });
});

describe("«Despliega modelos» in permission summaries (CR-566)", () => {
  const indicator = (within_: HTMLElement) =>
    within(within_).queryByRole("img", { name: "Escribe y despliega modelos" });

  it("marks my group in the group list when I may deploy there (GroupRow)", async () => {
    const member = profileFixture({
      memberships: [
        membership(north, "USER", {
          groups: [
            {
              group: {
                id: "00000000-0000-4000-a000-000000000098",
                name: "Ventas",
              },
              effective: { ...none, readInvoices: true, deployModels: true },
            },
          ],
        }),
      ],
    });
    mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: member }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: [sales] }),
    });
    renderApp({ route: "/groups" });
    const row = (await screen.findByText("Ventas")).closest(
      "li",
    ) as HTMLElement;
    expect(within(row).getByText("Puede leer facturas")).toBeTruthy();
    expect(indicator(row)).toBeTruthy();
  });

  it("marks my group in the group list when I may read models there (GroupRow)", async () => {
    const member = profileFixture({
      memberships: [
        membership(north, "USER", {
          groups: [
            {
              group: {
                id: "00000000-0000-4000-a000-000000000098",
                name: "Ventas",
              },
              effective: { ...none, readInvoices: true, readModels: true },
            },
          ],
        }),
      ],
    });
    mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: member }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: [sales] }),
    });
    renderApp({ route: "/groups" });
    const row = (await screen.findByText("Ventas")).closest(
      "li",
    ) as HTMLElement;
    expect(within(row).getByRole("img", { name: "Ve modelos" })).toBeTruthy();
    expect(indicator(row)).toBeNull();
  });

  it("shows no indicator in the group list without the flag", async () => {
    const member = profileFixture({
      memberships: [
        membership(north, "USER", {
          groups: [
            {
              group: {
                id: "00000000-0000-4000-a000-000000000098",
                name: "Ventas",
              },
              effective: { ...none, readInvoices: true },
            },
          ],
        }),
      ],
    });
    mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: member }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: [sales] }),
    });
    renderApp({ route: "/groups" });
    await screen.findByText("Puede leer facturas");
    expect(
      screen.queryByRole("img", { name: "Escribe y despliega modelos" }),
    ).toBeNull();
    expect(screen.queryByRole("img", { name: "Ve modelos" })).toBeNull();
  });

  it("marks the member rows of the group table that may deploy (GroupMembersScreen)", async () => {
    mockTransport({
      ...baseRoutes(),
      [MEMBERS_A]: () =>
        jsonResponse(
          groupMembershipsPage([
            carlaInGroup({ ...none, readInvoices: true, deployModels: true }),
            adaInGroup({ ...none, readInvoices: true, readModels: true }),
          ]),
        ),
    });
    renderApp({
      route: `${DETAIL}/00000000-0000-4000-a000-000000000097/members`,
    });
    const carla = (await screen.findByText("Carla Soto")).closest(
      "tr",
    ) as HTMLElement;
    const ada = screen.getByText("Ada Lovelace").closest("tr") as HTMLElement;
    expect(within(carla).getByText("1 de 4 permisos")).toBeTruthy();
    expect(indicator(carla)).toBeTruthy();
    expect(within(ada).getByText("1 de 4 permisos")).toBeTruthy();
    expect(indicator(ada)).toBeNull();
    expect(within(ada).getByRole("img", { name: "Ve modelos" })).toBeTruthy();
  });
});

// APP-16: the «Grupos» page draws only the groups the API lists. A USER with
// organization-level read no longer gets the organization's other groups, so
// a group it was removed from (or never joined) disappears once the list is
// read again, and its URL answers «no encontrado».
describe("APP-16 groups a USER does not belong to", () => {
  it("drops a group from the groups page when the API stops listing it, on the next visit", async () => {
    const member = profileFixture({
      memberships: [
        membership(north, "USER", {
          permissions: { ...none, readInvoices: true },
          groups: [
            { group: sales, effective: { ...none, readInvoices: true } },
          ],
        }),
      ],
    });
    let listed = [sales, accounting];
    const transport = mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: member }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: listed }),
    });
    renderApp({ route: "/groups" });
    expect(await screen.findByText("Contabilidad")).toBeTruthy();
    listed = [sales];
    // Opening the group and going back reads the list again (it is never
    // kept fresh across screens): the group the API no longer lists is gone.
    fireEvent.click(screen.getByRole("link", { name: "Ver grupo Ventas" }));
    await screen.findByRole("heading", { level: 1, name: "Ventas" });
    fireEvent.click(
      screen.getByRole("link", { name: "Grupos de Academia Norte" }),
    );
    expect(await screen.findByText("Ventas")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Contabilidad")).toBeNull());
    expect(screen.getByText("Ventas")).toBeTruthy();
    expect(
      transport.calls(
        "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups",
      ).length,
    ).toBeGreaterThan(1);
  });

  it("drops a group the API stops listing when the person comes back to the tab (APP-16 AC-01)", async () => {
    const member = profileFixture({
      memberships: [
        membership(north, "USER", {
          groups: [
            { group: sales, effective: { ...none, readInvoices: true } },
          ],
        }),
      ],
    });
    let listed = [sales, accounting];
    mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: member }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: listed }),
    });
    renderApp({ route: "/groups" });
    expect(await screen.findByText("Contabilidad")).toBeTruthy();
    listed = [sales];
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(screen.queryByText("Contabilidad")).toBeNull());
    expect(screen.getByText("Ventas")).toBeTruthy();
    act(() => focusManager.setFocused(undefined));
  });

  it("answers not found at the URL of a group the API does not list", async () => {
    const member = profileFixture({
      memberships: [
        membership(north, "USER", {
          permissions: { ...none, readInvoices: true },
          groups: [
            { group: sales, effective: { ...none, readInvoices: true } },
          ],
        }),
      ],
    });
    mockTransport({
      "GET /api/v1/auth/profile": () => jsonResponse({ profile: member }),
      "GET /api/v1/groups": () => jsonResponse({ groups: [] }),
      "GET /api/v1/organizations/00000000-0000-4000-9000-000000000001/groups":
        () => jsonResponse({ groups: [sales] }),
    });
    renderApp({ route: `${DETAIL}/${accounting.id}` });
    expect(
      await screen.findByText(
        "No encontramos ese grupo entre los que puedes ver.",
      ),
    ).toBeTruthy();
  });
});
