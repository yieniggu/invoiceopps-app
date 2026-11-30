import { afterEach, describe, expect, it, vi } from "vitest";

import {
  allowedMlflowScopes,
  type MlflowAccess,
} from "../../src/features/api-tokens/mlflow-access.js";
import {
  loadOrganizationGroups,
  MLFLOW_ORG_GROUPS_CAP,
  mlflowContextsOf,
  type MlflowUserState,
  type OrganizationGroups,
} from "../../src/features/api-tokens/session-introspection.js";

// MLOPS-08: scoped MLflow/model permissions. `deployModels` is the WRITE flag,
// the effective read is `readModels || deployModels`, and an organization flag
// applies to every group of the organization.

const NONE = { readModels: false, deployModels: false };
const READ = { readModels: true, deployModels: false };
const WRITE = { readModels: false, deployModels: true };

function userWith(options: {
  disabledAt?: Date | null;
  mustChangePassword?: boolean;
  org: { readModels: boolean; deployModels: boolean };
  groups: Array<{
    id: string;
    name: string;
    membership?: { readModels: boolean; deployModels: boolean };
  }>;
}): MlflowUserState {
  return {
    id: "user-1",
    disabledAt: options.disabledAt ?? null,
    mustChangePassword: options.mustChangePassword ?? false,
    memberships: [
      {
        ...options.org,
        organization: {
          id: "org-1",
          name: "Org",
        },
        groupMemberships: options.groups.flatMap((group) =>
          group.membership
            ? [
                {
                  groupId: group.id,
                  ...group.membership,
                  group: { id: group.id, name: group.name },
                },
              ]
            : [],
        ),
      },
    ],
  } as MlflowUserState;
}

describe("allowedMlflowScopes (MLOPS-08 AC-04, AC-06)", () => {
  const BOTH = ["mlflow:read", "mlflow:write"] as const;
  const access = (read: boolean, write: boolean): MlflowAccess => ({
    read,
    write,
  });

  it("keeps every stored scope when the owner can still read and write", () => {
    expect(allowedMlflowScopes(access(true, true), [...BOTH])).toEqual(BOTH);
  });

  it("drops mlflow:write when the owner lost write", () => {
    expect(allowedMlflowScopes(access(true, false), [...BOTH])).toEqual([
      "mlflow:read",
    ]);
  });

  it("returns nothing without read, even for a stored write scope", () => {
    expect(allowedMlflowScopes(access(false, false), [...BOTH])).toEqual([]);
    expect(allowedMlflowScopes(access(false, true), ["mlflow:write"])).toEqual(
      [],
    );
  });

  it("never adds a scope the token does not store", () => {
    expect(allowedMlflowScopes(access(true, true), ["mlflow:read"])).toEqual([
      "mlflow:read",
    ]);
  });
});

describe("mlflowContextsOf (MLOPS-08 AC-02, AC-03, AC-05)", () => {
  const groups = [
    { id: "g-a", name: "A" },
    { id: "g-b", name: "B" },
  ];
  // What `loadOrganizationGroups` returns for an organization reader.
  const orgGroups: OrganizationGroups = new Map([["org-1", groups]]);

  it("offers no context without any effective read", () => {
    expect(mlflowContextsOf(userWith({ org: NONE, groups }))).toEqual([]);
  });

  it("offers every group of the organization, read-only, to an organization reader", () => {
    expect(
      mlflowContextsOf(userWith({ org: READ, groups }), orgGroups),
    ).toEqual([
      { organizationId: "org-1", groupId: null, label: "Org", canWrite: false },
      {
        organizationId: "org-1",
        groupId: "g-a",
        label: "Org / A",
        canWrite: false,
      },
      {
        organizationId: "org-1",
        groupId: "g-b",
        label: "Org / B",
        canWrite: false,
      },
    ]);
  });

  it("lets an organization writer write in the organization and in every group", () => {
    const contexts = mlflowContextsOf(
      userWith({ org: WRITE, groups }),
      orgGroups,
    );
    expect(contexts.map((c) => [c.groupId, c.canWrite])).toEqual([
      [null, true],
      ["g-a", true],
      ["g-b", true],
    ]);
  });

  it("keeps a member group beyond the cap, with its group-level write", () => {
    const capped = Array.from({ length: MLFLOW_ORG_GROUPS_CAP }, (_, i) => ({
      id: `g-${String(i).padStart(3, "0")}`,
      name: `G${String(i).padStart(3, "0")}`,
    }));
    const beyond = { id: "g-zzz", name: "Zzz" };
    const user = userWith({
      org: READ,
      groups: [{ ...beyond, membership: WRITE }],
    });
    const contexts = mlflowContextsOf(user, new Map([["org-1", capped]]));
    expect(contexts).toHaveLength(1 + MLFLOW_ORG_GROUPS_CAP + 1);
    expect(contexts.at(-1)).toEqual({
      organizationId: "org-1",
      groupId: "g-zzz",
      label: "Org / Zzz",
      canWrite: true,
    });
  });

  it("does not duplicate a member group already inside the cap", () => {
    const contexts = mlflowContextsOf(
      userWith({
        org: READ,
        groups: [{ id: "g-a", name: "A", membership: WRITE }],
      }),
      orgGroups,
    );
    expect(contexts.map((c) => [c.groupId, c.canWrite])).toEqual([
      [null, false],
      ["g-a", true],
      ["g-b", false],
    ]);
  });

  it("offers only the group where a group flag grants read, never the organization", () => {
    const contexts = mlflowContextsOf(
      userWith({
        org: NONE,
        groups: [
          { id: "g-a", name: "A", membership: READ },
          { id: "g-b", name: "B", membership: NONE },
          { id: "g-c", name: "C" },
        ],
      }),
    );
    expect(contexts).toEqual([
      {
        organizationId: "org-1",
        groupId: "g-a",
        label: "Org / A",
        canWrite: false,
      },
    ]);
  });

  it("treats a group write flag as read and write in that group only", () => {
    const contexts = mlflowContextsOf(
      userWith({
        org: READ,
        groups: [
          { id: "g-a", name: "A", membership: WRITE },
          { id: "g-b", name: "B" },
        ],
      }),
      orgGroups,
    );
    expect(contexts.map((c) => [c.groupId, c.canWrite])).toEqual([
      [null, false],
      ["g-a", true],
      ["g-b", false],
    ]);
  });

  it("offers nothing to a disabled user or one still onboarding", () => {
    expect(
      mlflowContextsOf(
        userWith({ org: WRITE, groups, disabledAt: new Date(0) }),
      ),
    ).toEqual([]);
    expect(
      mlflowContextsOf(
        userWith({ org: WRITE, groups, mustChangePassword: true }),
      ),
    ).toEqual([]);
  });
});

describe("loadOrganizationGroups (MLOPS-08 CR-004)", () => {
  afterEach(() => vi.restoreAllMocks());

  function fakePrisma(groupCount: number) {
    const findMany = vi.fn(async (args: { take: number }) =>
      Array.from({ length: Math.min(groupCount, args.take) }, (_, index) => ({
        id: `g-${String(index).padStart(4, "0")}`,
        name: "N",
      })),
    );
    return { prisma: { group: { findMany } }, findMany };
  }

  it("loads no group at all for a user without organization read", async () => {
    const { prisma, findMany } = fakePrisma(5);
    const user = userWith({
      org: NONE,
      groups: [{ id: "g-a", name: "A", membership: READ }],
    });
    const loaded = await loadOrganizationGroups(prisma as never, user);
    expect(findMany).not.toHaveBeenCalled();
    expect(loaded.size).toBe(0);
    // The member group with its own read flag is still offered.
    expect(mlflowContextsOf(user, loaded).map((c) => c.groupId)).toEqual([
      "g-a",
    ]);
  });

  it("loads no group for a disabled user", async () => {
    const { prisma, findMany } = fakePrisma(5);
    await loadOrganizationGroups(
      prisma as never,
      userWith({ org: READ, groups: [], disabledAt: new Date(0) }),
    );
    expect(findMany).not.toHaveBeenCalled();
  });

  it("queries a bounded, deterministically ordered page for an organization reader", async () => {
    const { prisma, findMany } = fakePrisma(3);
    const loaded = await loadOrganizationGroups(
      prisma as never,
      userWith({ org: READ, groups: [] }),
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: "org-1" },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: MLFLOW_ORG_GROUPS_CAP + 1,
      }),
    );
    expect(loaded.get("org-1")).toHaveLength(3);
  });

  it("truncates beyond the cap and logs instead of failing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { prisma } = fakePrisma(MLFLOW_ORG_GROUPS_CAP + 50);
    const loaded = await loadOrganizationGroups(
      prisma as never,
      userWith({ org: READ, groups: [] }),
    );
    expect(loaded.get("org-1")).toHaveLength(MLFLOW_ORG_GROUPS_CAP);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      "mlflow_org_groups_truncated",
    );
  });
});
