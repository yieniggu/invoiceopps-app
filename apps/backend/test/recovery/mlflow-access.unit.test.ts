import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  allowedMlflowScopes,
  type MlflowAccess,
} from "../../src/features/api-tokens/mlflow-access.js";
import {
  loadOrganizationGroups,
  MLFLOW_ORG_GROUPS_CAP,
  MLFLOW_TRUNCATION_LOG_WINDOW_MS,
  mlflowContextsOf,
  type MlflowUserState,
  resetMlflowTruncationLog,
  type OrganizationGroups,
} from "../../src/features/api-tokens/session-introspection.js";

// MLOPS-08: scoped MLflow/model permissions. `deployModels` is the WRITE flag,
// the effective read is `readModels || deployModels`. Each level applies only
// to its own context: organization flags never reach a group, a group needs
// its own membership. An organization ADMIN reads (never writes through the
// role) its organization and every group of it (CR-009).

const NONE = { readModels: false, deployModels: false };
const READ = { readModels: true, deployModels: false };
const WRITE = { readModels: false, deployModels: true };

function userWith(options: {
  role?: "ADMIN" | "USER";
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
        role: options.role ?? "USER",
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
  // What `loadOrganizationGroups` returns for an organization ADMIN.
  const orgGroups: OrganizationGroups = new Map([["org-1", groups]]);

  it("offers no context without any effective read", () => {
    expect(mlflowContextsOf(userWith({ org: NONE, groups }))).toEqual([]);
  });

  it("offers only the organization to an organization reader: no group without its own membership", () => {
    expect(
      mlflowContextsOf(userWith({ org: READ, groups }), orgGroups),
    ).toEqual([
      { organizationId: "org-1", groupId: null, label: "Org", canWrite: false },
    ]);
  });

  it("offers an organization ADMIN without flags its organization and every group, read-only", () => {
    expect(
      mlflowContextsOf(
        userWith({ role: "ADMIN", org: NONE, groups }),
        orgGroups,
      ),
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

  it("lets an organization writer write in the organization only, never in a group", () => {
    const contexts = mlflowContextsOf(
      userWith({ org: WRITE, groups }),
      orgGroups,
    );
    expect(contexts.map((c) => [c.groupId, c.canWrite])).toEqual([
      [null, true],
    ]);
  });

  it("lets an ADMIN writer write in the organization and read-only in groups without its own write", () => {
    const contexts = mlflowContextsOf(
      userWith({
        role: "ADMIN",
        org: WRITE,
        groups: [{ id: "g-b", name: "B", membership: WRITE }],
      }),
      orgGroups,
    );
    expect(contexts.map((c) => [c.groupId, c.canWrite])).toEqual([
      [null, true],
      ["g-a", false],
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
      role: "ADMIN",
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
        role: "ADMIN",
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
  beforeEach(() => resetMlflowTruncationLog());
  afterEach(() => vi.restoreAllMocks());

  function fakePrisma(groupCount: number) {
    const findMany = vi.fn(async (args: { take: number }) =>
      Array.from({ length: Math.min(groupCount, args.take) }, (_, index) => ({
        id: `g-${String(index).padStart(4, "0")}`,
        name: "N",
      })),
    );
    const count = vi.fn(async () => groupCount);
    return { prisma: { group: { findMany, count } }, findMany, count };
  }

  it("loads no group at all for a user who administers no organization, even with organization flags", async () => {
    const { prisma, findMany } = fakePrisma(5);
    const user = userWith({
      org: WRITE,
      groups: [{ id: "g-a", name: "A", membership: READ }],
    });
    const loaded = await loadOrganizationGroups(prisma as never, user);
    expect(findMany).not.toHaveBeenCalled();
    expect(loaded.size).toBe(0);
    // The member group with its own read flag is still offered.
    expect(mlflowContextsOf(user, loaded).map((c) => c.groupId)).toEqual([
      null,
      "g-a",
    ]);
  });

  it("loads no group for a disabled user", async () => {
    const { prisma, findMany } = fakePrisma(5);
    await loadOrganizationGroups(
      prisma as never,
      userWith({
        role: "ADMIN",
        org: READ,
        groups: [],
        disabledAt: new Date(0),
      }),
    );
    expect(findMany).not.toHaveBeenCalled();
  });

  it("queries a bounded, deterministically ordered page for an organization ADMIN", async () => {
    const { prisma, findMany } = fakePrisma(3);
    const loaded = await loadOrganizationGroups(
      prisma as never,
      userWith({ role: "ADMIN", org: NONE, groups: [] }),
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
      userWith({ role: "ADMIN", org: READ, groups: [] }),
    );
    expect(loaded.get("org-1")).toHaveLength(MLFLOW_ORG_GROUPS_CAP);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(warn.mock.calls[0]?.[0])) as Record<
      string,
      unknown
    >;
    // A structured line operators can count and alert on (CR-905).
    expect(line).toMatchObject({
      level: "warn",
      event: "mlflow_org_groups_truncated",
      feature: "mlflow",
      organizationId: "org-1",
      targetUserId: "user-1",
      threshold: MLFLOW_ORG_GROUPS_CAP,
      totalCount: MLFLOW_ORG_GROUPS_CAP + 50,
      hiddenCount: 50,
    });
  });

  it("logs the truncation once per organization per window", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { prisma, count } = fakePrisma(MLFLOW_ORG_GROUPS_CAP + 50);
    const admin = userWith({ role: "ADMIN", org: READ, groups: [] });
    let nowMs = 1_000_000;
    const now = () => nowMs;

    await loadOrganizationGroups(prisma as never, admin, now);
    expect(warn).toHaveBeenCalledTimes(1);

    nowMs += MLFLOW_TRUNCATION_LOG_WINDOW_MS - 1;
    const again = await loadOrganizationGroups(prisma as never, admin, now);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenCalledTimes(1);
    // The list is still truncated; only the log is deduplicated.
    expect(again.get("org-1")).toHaveLength(MLFLOW_ORG_GROUPS_CAP);

    nowMs += 1;
    await loadOrganizationGroups(prisma as never, admin, now);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("counts the groups only when the cap is exceeded", async () => {
    const { prisma, count } = fakePrisma(MLFLOW_ORG_GROUPS_CAP);
    await loadOrganizationGroups(
      prisma as never,
      userWith({ role: "ADMIN", org: READ, groups: [] }),
    );
    expect(count).not.toHaveBeenCalled();
  });
});
