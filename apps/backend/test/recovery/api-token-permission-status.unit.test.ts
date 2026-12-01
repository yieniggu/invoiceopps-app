import { describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "../../src/generated/prisma/client.js";

const mlflowAccessOf = vi.hoisted(() => vi.fn());
vi.mock("../../src/features/api-tokens/mlflow-access.js", async (original) => ({
  ...(await original<
    typeof import("../../src/features/api-tokens/mlflow-access.js")
  >()),
  mlflowAccessOf,
}));

const loadEffectivePermissions = vi.hoisted(() => vi.fn());
vi.mock(
  "../../src/features/groups/invoice-permissions.js",
  async (original) => ({
    ...(await original<
      typeof import("../../src/features/groups/invoice-permissions.js")
    >()),
    loadEffectivePermissions,
  }),
);

const ALL_INVOICE_FLAGS = {
  readInvoices: true,
  createInvoices: true,
  deleteOwnInvoices: true,
  deleteOthersInvoices: true,
  deployModels: false,
  readModels: false,
};

const { createApiTokenService } =
  await import("../../src/features/api-tokens/services.js");

// MLOPS-08 CR-009: the token list explains a token that the owner's current
// permissions limit, without changing what the token is issued with.

const USER = "user-1";
const ORG = "org-1";
const DAY_MS = 24 * 60 * 60 * 1000;

function row(
  id: string,
  options: {
    scopes: string[];
    groupId?: string | null;
    revokedAt?: Date | null;
    expiresAt?: Date;
  },
) {
  return {
    id,
    name: id,
    userId: USER,
    organizationId: ORG,
    groupId: options.groupId ?? null,
    scopes: options.scopes,
    createdAt: new Date(),
    expiresAt: options.expiresAt ?? new Date(Date.now() + DAY_MS),
    revokedAt: options.revokedAt ?? null,
  };
}

function serviceWith(rows: ReturnType<typeof row>[]) {
  const prisma = {
    apiToken: {
      findMany: vi.fn(async () => rows),
      count: vi.fn(async () => rows.length),
    },
  } as unknown as PrismaClient;
  return createApiTokenService(prisma);
}

const QUERY = { organizationId: ORG, page: 1, pageSize: 20 } as never;

describe("listTokens permission status", () => {
  it("flags a write-only token whose owner lost write, listing the unusable scope", async () => {
    mlflowAccessOf.mockReset().mockResolvedValue({ read: true, write: false });
    const page = await serviceWith([
      row("t-write", { scopes: ["MLFLOW_WRITE"] }),
    ]).listTokens(USER, QUERY);

    expect(page.items[0]).toMatchObject({
      scopes: ["mlflow:write"],
      unusableScopes: ["mlflow:write"],
      limitedByPermissions: true,
    });
  });

  it("keeps a token with full access unflagged and never changes its scopes", async () => {
    mlflowAccessOf.mockReset().mockResolvedValue({ read: true, write: true });
    const page = await serviceWith([
      row("t-both", { scopes: ["MLFLOW_READ", "MLFLOW_WRITE"] }),
    ]).listTokens(USER, QUERY);

    expect(page.items[0]).toMatchObject({
      scopes: ["mlflow:read", "mlflow:write"],
      unusableScopes: [],
      limitedByPermissions: false,
    });
  });

  it("marks every MLflow scope unusable without read", async () => {
    mlflowAccessOf.mockReset().mockResolvedValue({ read: false, write: false });
    const page = await serviceWith([
      row("t-both", { scopes: ["MLFLOW_READ", "MLFLOW_WRITE"] }),
    ]).listTokens(USER, QUERY);

    expect(page.items[0]?.unusableScopes).toEqual([
      "mlflow:read",
      "mlflow:write",
    ]);
  });

  it("checks access once per (organization, group), skipping revoked, expired and invoice-only tokens", async () => {
    mlflowAccessOf.mockReset().mockResolvedValue({ read: true, write: true });
    loadEffectivePermissions.mockReset().mockResolvedValue(ALL_INVOICE_FLAGS);
    const page = await serviceWith([
      row("a", { scopes: ["MLFLOW_READ"] }),
      row("b", { scopes: ["MLFLOW_WRITE"] }),
      row("c", { scopes: ["MLFLOW_READ"], groupId: "g-1" }),
      row("revoked", { scopes: ["MLFLOW_READ"], revokedAt: new Date() }),
      row("expired", {
        scopes: ["MLFLOW_READ"],
        expiresAt: new Date(Date.now() - DAY_MS),
      }),
      row("invoices", { scopes: ["INVOICES_READ"] }),
    ]).listTokens(USER, QUERY);

    expect(mlflowAccessOf).toHaveBeenCalledTimes(2);
    expect(page.items.map((item) => item.limitedByPermissions)).toEqual(
      Array(6).fill(false),
    );
  });
});

// CR-906: invoice scopes are explained the same way, by the owner's current
// flags in the token's scope (organization flags for an organization token,
// the group membership flags for a group token).
describe("listTokens invoice permission status", () => {
  it("lists the invoice scopes whose flag the owner lost in the token's scope", async () => {
    mlflowAccessOf.mockReset();
    loadEffectivePermissions
      .mockReset()
      .mockResolvedValue({ ...ALL_INVOICE_FLAGS, createInvoices: false });
    const page = await serviceWith([
      row("t", { scopes: ["INVOICES_READ", "INVOICES_CREATE"] }),
    ]).listTokens(USER, QUERY);

    expect(page.items[0]).toMatchObject({
      scopes: ["invoices:read", "invoices:create"],
      unusableScopes: ["invoices:create"],
      limitedByPermissions: true,
    });
    expect(mlflowAccessOf).not.toHaveBeenCalled();
  });

  it("marks every scope of a group token unusable when the owner left the group", async () => {
    mlflowAccessOf.mockReset().mockResolvedValue({ read: false, write: false });
    loadEffectivePermissions.mockReset().mockResolvedValue({
      ...ALL_INVOICE_FLAGS,
      readInvoices: false,
      createInvoices: false,
      deleteOwnInvoices: false,
      deleteOthersInvoices: false,
    });
    const page = await serviceWith([
      row("g", {
        scopes: ["INVOICES_READ", "MLFLOW_READ"],
        groupId: "g-1",
      }),
    ]).listTokens(USER, QUERY);

    expect(page.items[0]?.unusableScopes).toEqual([
      "invoices:read",
      "mlflow:read",
    ]);
    expect(loadEffectivePermissions).toHaveBeenCalledWith(expect.anything(), {
      userId: USER,
      organizationId: ORG,
      groupId: "g-1",
    });
  });

  it("loads the invoice flags once per (organization, group) and never for revoked or expired tokens", async () => {
    loadEffectivePermissions.mockReset().mockResolvedValue(ALL_INVOICE_FLAGS);
    const page = await serviceWith([
      row("a", { scopes: ["INVOICES_READ"] }),
      row("b", { scopes: ["INVOICES_CREATE"] }),
      row("c", { scopes: ["INVOICES_READ"], groupId: "g-1" }),
      row("revoked", { scopes: ["INVOICES_READ"], revokedAt: new Date() }),
      row("expired", {
        scopes: ["INVOICES_READ"],
        expiresAt: new Date(Date.now() - DAY_MS),
      }),
    ]).listTokens(USER, QUERY);

    expect(loadEffectivePermissions).toHaveBeenCalledTimes(2);
    expect(page.items.every((item) => !item.limitedByPermissions)).toBe(true);
  });
});
