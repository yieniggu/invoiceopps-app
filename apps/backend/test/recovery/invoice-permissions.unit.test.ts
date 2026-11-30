import { describe, expect, it } from "vitest";

import {
  canDeleteInvoice,
  NO_INVOICE_PERMISSIONS,
  PERMISSION_SELECT,
  permissionsOf,
  resolveEffectivePermissions,
  type InvoicePermissions,
} from "../../src/features/groups/invoice-permissions.js";

const OWN_CREATOR = "user-actor";
const OTHER_CREATOR = "user-someone-else";

const KEYS = [
  "readInvoices",
  "createInvoices",
  "deleteOwnInvoices",
  "deleteOthersInvoices",
] as const satisfies ReadonlyArray<keyof InvoicePermissions>;

// Every combination of the four independent flags.
const COMBINATIONS: InvoicePermissions[] = Array.from(
  { length: 16 },
  (_unused, bits) => ({
    readInvoices: (bits & 1) !== 0,
    createInvoices: (bits & 2) !== 0,
    deleteOwnInvoices: (bits & 4) !== 0,
    deleteOthersInvoices: (bits & 8) !== 0,
    deployModels: false,
    readModels: false,
  }),
);

const ALL_FALSE: InvoicePermissions = {
  readInvoices: false,
  createInvoices: false,
  deleteOwnInvoices: false,
  deleteOthersInvoices: false,
  deployModels: false,
  readModels: false,
};

function or(a: InvoicePermissions, b: InvoicePermissions): InvoicePermissions {
  return {
    readInvoices: a.readInvoices || b.readInvoices,
    createInvoices: a.createInvoices || b.createInvoices,
    deleteOwnInvoices: a.deleteOwnInvoices || b.deleteOwnInvoices,
    deleteOthersInvoices: a.deleteOthersInvoices || b.deleteOthersInvoices,
    deployModels: a.deployModels || b.deployModels,
    readModels: a.readModels || b.readModels,
  };
}

function label(flags: InvoicePermissions) {
  return KEYS.map((key) => (flags[key] ? "1" : "0")).join("");
}

const PAIRS = COMBINATIONS.flatMap((org) =>
  COMBINATIONS.map((group) => ({
    org,
    group,
    title: `org=${label(org)} group=${label(group)}`,
  })),
);

describe("RP0-22 NO_INVOICE_PERMISSIONS", () => {
  it("is all false", () => {
    expect(NO_INVOICE_PERMISSIONS).toEqual(ALL_FALSE);
  });
});

describe("RP0-22 effective permissions in group scope", () => {
  it("covers 16 x 16 flag combinations", () => {
    expect(PAIRS).toHaveLength(256);
    expect(new Set(PAIRS.map((pair) => pair.title)).size).toBe(256);
  });

  it.each(PAIRS)(
    "ORs organization and group flags for $title",
    ({ org, group }) => {
      expect(
        resolveEffectivePermissions({
          organizationEnabled: true,
          onboardingComplete: true,
          organizationMembership: { permissions: org },
          groupMembership: { permissions: group },
          scope: "group",
        }),
      ).toEqual(or(org, group));
    },
  );

  it.each(COMBINATIONS)(
    "ignores group flags without a group membership for org=%j",
    (org) => {
      expect(
        resolveEffectivePermissions({
          organizationEnabled: true,
          onboardingComplete: true,
          organizationMembership: { permissions: org },
          groupMembership: null,
          scope: "group",
        }),
      ).toEqual(org);
    },
  );
});

describe("RP0-22 effective permissions in organization scope", () => {
  it.each(PAIRS)(
    "uses only organization flags for $title",
    ({ org, group }) => {
      expect(
        resolveEffectivePermissions({
          organizationEnabled: true,
          onboardingComplete: true,
          organizationMembership: { permissions: org },
          groupMembership: { permissions: group },
          scope: "organization",
        }),
      ).toEqual(org);
    },
  );

  it.each(COMBINATIONS)(
    "uses only organization flags without a group membership for org=%j",
    (org) => {
      expect(
        resolveEffectivePermissions({
          organizationEnabled: true,
          onboardingComplete: true,
          organizationMembership: { permissions: org },
          groupMembership: null,
          scope: "organization",
        }),
      ).toEqual(org);
    },
  );
});

describe("RP0-22 effective permissions gates", () => {
  const ALL_TRUE = COMBINATIONS[15]!;

  it.each(["organization", "group"] as const)(
    "grants nothing without an organization membership in %s scope",
    (scope) => {
      for (const group of COMBINATIONS) {
        expect(
          resolveEffectivePermissions({
            organizationEnabled: true,
            onboardingComplete: true,
            organizationMembership: null,
            groupMembership: { permissions: group },
            scope,
          }),
        ).toEqual(ALL_FALSE);
      }
    },
  );

  it.each(["organization", "group"] as const)(
    "grants nothing when the organization is disabled in %s scope",
    (scope) => {
      expect(
        resolveEffectivePermissions({
          organizationEnabled: false,
          onboardingComplete: true,
          organizationMembership: { permissions: ALL_TRUE },
          groupMembership: { permissions: ALL_TRUE },
          scope,
        }),
      ).toEqual(ALL_FALSE);
    },
  );

  it.each(["organization", "group"] as const)(
    "grants nothing while onboarding is incomplete in %s scope",
    (scope) => {
      expect(
        resolveEffectivePermissions({
          organizationEnabled: true,
          onboardingComplete: false,
          organizationMembership: { permissions: ALL_TRUE },
          groupMembership: { permissions: ALL_TRUE },
          scope,
        }),
      ).toEqual(ALL_FALSE);
    },
  );

  it("takes no role input: a membership with all flags false resolves to nothing", () => {
    // The input has no role field; an ADMIN is represented only by the flags
    // stored on its membership, so an ADMIN with all flags false gets nothing.
    expect(resolveEffectivePermissions.length).toBe(1);
    const adminMembership = { role: "ADMIN", permissions: ALL_FALSE };
    for (const scope of ["organization", "group"] as const) {
      expect(
        resolveEffectivePermissions({
          organizationEnabled: true,
          onboardingComplete: true,
          organizationMembership: adminMembership,
          groupMembership: { role: "ADMIN", permissions: ALL_FALSE } as {
            permissions: InvoicePermissions;
          },
          scope,
        }),
      ).toEqual(ALL_FALSE);
    }
  });

  it.each(KEYS)("treats %s independently: no other flag is implied", (key) => {
    const only: InvoicePermissions = { ...ALL_FALSE, [key]: true };
    for (const scope of ["organization", "group"] as const) {
      expect(
        resolveEffectivePermissions({
          organizationEnabled: true,
          onboardingComplete: true,
          organizationMembership: { permissions: only },
          groupMembership: null,
          scope,
        }),
      ).toEqual(only);
    }
  });
});

// MLOPS-08: the models flags. `deployModels` is the WRITE flag and `readModels`
// the READ flag; the effective read is `readModels || deployModels` (write
// implies read), computed by the resolver and never stored.
const MODEL_FLAGS = [
  { readModels: false, deployModels: false },
  { readModels: true, deployModels: false },
  { readModels: false, deployModels: true },
  { readModels: true, deployModels: true },
];
const MODEL_PAIRS = MODEL_FLAGS.flatMap((org) =>
  MODEL_FLAGS.map((group) => ({ org, group })),
);

describe("MLOPS-08 effective models permissions", () => {
  const resolve = (
    org: (typeof MODEL_FLAGS)[number],
    group: (typeof MODEL_FLAGS)[number] | null,
    scope: "organization" | "group",
  ) =>
    resolveEffectivePermissions({
      organizationEnabled: true,
      onboardingComplete: true,
      organizationMembership: { permissions: { ...ALL_FALSE, ...org } },
      groupMembership: group && { permissions: { ...ALL_FALSE, ...group } },
      scope,
    });

  it.each(MODEL_PAIRS)(
    "ORs organization and group flags and lets write imply read for org=$org group=$group",
    ({ org, group }) => {
      const effective = resolve(org, group, "group");
      expect(effective.deployModels).toBe(
        org.deployModels || group.deployModels,
      );
      expect(effective.readModels).toBe(
        org.readModels ||
          group.readModels ||
          org.deployModels ||
          group.deployModels,
      );
    },
  );

  it.each(MODEL_FLAGS)(
    "cascades the organization flags to a group without membership for %j",
    (org) => {
      const effective = resolve(org, null, "group");
      expect(effective.deployModels).toBe(org.deployModels);
      expect(effective.readModels).toBe(org.readModels || org.deployModels);
    },
  );

  it.each(MODEL_PAIRS)(
    "uses only the organization flags in organization scope for org=$org group=$group",
    ({ org, group }) => {
      const effective = resolve(org, group, "organization");
      expect(effective.deployModels).toBe(org.deployModels);
      expect(effective.readModels).toBe(org.readModels || org.deployModels);
    },
  );

  it("never lets readModels grant write or any invoice flag", () => {
    expect(
      resolve({ readModels: true, deployModels: false }, null, "group"),
    ).toEqual({ ...ALL_FALSE, readModels: true });
  });

  it.each(["organization", "group"] as const)(
    "grants no model access when the organization is disabled or onboarding is pending in %s scope",
    (scope) => {
      const flags = { ...ALL_FALSE, readModels: true, deployModels: true };
      for (const gate of [
        { organizationEnabled: false, onboardingComplete: true },
        { organizationEnabled: true, onboardingComplete: false },
      ]) {
        expect(
          resolveEffectivePermissions({
            ...gate,
            organizationMembership: { permissions: flags },
            groupMembership: { permissions: flags },
            scope,
          }),
        ).toEqual(ALL_FALSE);
      }
    },
  );

  it("exposes readModels in NO_INVOICE_PERMISSIONS and PERMISSION_SELECT", () => {
    expect(NO_INVOICE_PERMISSIONS.readModels).toBe(false);
    expect(PERMISSION_SELECT.readModels).toBe(true);
    expect(permissionsOf({ ...ALL_FALSE, readModels: true }).readModels).toBe(
      true,
    );
  });
});

describe("RP0-22 canDeleteInvoice", () => {
  it.each(COMBINATIONS)(
    "deletes an own invoice only with deleteOwnInvoices for %j",
    (flags) => {
      expect(canDeleteInvoice(flags, OWN_CREATOR, OWN_CREATOR)).toBe(
        flags.deleteOwnInvoices,
      );
    },
  );

  it.each(COMBINATIONS)(
    "deletes another person's invoice only with deleteOthersInvoices for %j",
    (flags) => {
      expect(canDeleteInvoice(flags, OTHER_CREATOR, OWN_CREATOR)).toBe(
        flags.deleteOthersInvoices,
      );
    },
  );

  it.each(COMBINATIONS)(
    "never lets read or create grant delete for %j",
    (flags) => {
      if (!flags.deleteOwnInvoices && !flags.deleteOthersInvoices) {
        expect(canDeleteInvoice(flags, OWN_CREATOR, OWN_CREATOR)).toBe(false);
        expect(canDeleteInvoice(flags, OTHER_CREATOR, OWN_CREATOR)).toBe(false);
      }
    },
  );
});
