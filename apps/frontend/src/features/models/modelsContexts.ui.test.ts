import { describe, expect, it } from "vitest";

import {
  hasModelsAccess,
  modelsContextOptions,
  selectedModelsContext,
} from "./modelsContexts";
import { NO_PERMISSIONS } from "../permissions/types";
import type { Profile } from "../auth/types";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const GROUP = "33333333-3333-4333-8333-333333333333";
const DEPLOY = { ...NO_PERMISSIONS, deployModels: true, readModels: true };
const READ = { ...NO_PERMISSIONS, readModels: true };

const profile = (): Pick<Profile, "memberships"> => ({
  memberships: [
    {
      organization: { id: ORG_A, name: "Acme", slug: "acme", mlEnabled: true },
      role: "USER",
      permissions: DEPLOY,
      groups: [
        {
          group: { id: GROUP, name: "Finanzas" },
          permissions: NO_PERMISSIONS,
          effective: DEPLOY,
        },
      ],
    },
    {
      organization: { id: ORG_B, name: "Beta", slug: "beta", mlEnabled: false },
      role: "ADMIN",
      permissions: DEPLOY,
      groups: [],
    },
  ],
});

describe("models contexts", () => {
  it("offers the organization and its groups, only for organizations that enabled it", () => {
    const options = modelsContextOptions(profile());
    expect(options.map((option) => option.label)).toEqual([
      "Organización · Acme",
      "Grupo Finanzas · Acme",
    ]);
    expect(options.every((option) => option.canDeploy)).toBe(true);
    expect(hasModelsAccess(profile())).toBe(true);
    expect(
      hasModelsAccess({
        memberships: [{ ...profile().memberships[1]! }],
      }),
    ).toBe(false);
  });

  it("derives canDeploy from the write flag in each context, not from the role", () => {
    const base = profile();
    base.memberships[0]!.permissions = READ;
    base.memberships[0]!.groups[0]!.effective = READ;
    expect(modelsContextOptions(base).map((o) => o.canDeploy)).toEqual([
      false,
      false,
    ]);
  });

  it("offers only the contexts with effective read (MLOPS-08 AC-09)", () => {
    const base = profile();
    // No flag at all in the organization (an ADMIN gets nothing): only the
    // group whose effective flags grant read is offered.
    base.memberships[0]!.role = "ADMIN";
    base.memberships[0]!.permissions = NO_PERMISSIONS;
    base.memberships[0]!.groups[0]!.effective = READ;
    expect(modelsContextOptions(base).map((o) => o.label)).toEqual([
      "Grupo Finanzas · Acme",
    ]);
    // Nothing readable anywhere: the section is not offered at all.
    base.memberships[0]!.groups[0]!.effective = NO_PERMISSIONS;
    expect(modelsContextOptions(base)).toEqual([]);
    expect(hasModelsAccess(base)).toBe(false);
  });

  it("treats deployModels as read even when readModels is off", () => {
    const base = profile();
    const writeOnly = { ...NO_PERMISSIONS, deployModels: true };
    base.memberships[0]!.permissions = writeOnly;
    base.memberships[0]!.groups[0]!.effective = writeOnly;
    expect(modelsContextOptions(base).map((o) => o.canDeploy)).toEqual([
      true,
      true,
    ]);
  });

  it("offers the organization to a reader, read-only", () => {
    const base = profile();
    base.memberships[0]!.permissions = READ;
    base.memberships[0]!.groups[0]!.effective = READ;
    expect(
      modelsContextOptions(base).map((o) => [o.label, o.canDeploy]),
    ).toEqual([
      ["Organización · Acme", false],
      ["Grupo Finanzas · Acme", false],
    ]);
  });

  it("adds the organization's other groups when the organization grants read (CR-003)", () => {
    const base = profile();
    base.memberships[0]!.permissions = READ;
    base.memberships[0]!.groups = [];
    const reachable = { id: GROUP, name: "Finanzas" };
    const groups = new Map([[ORG_A, [reachable]]]);
    expect(
      modelsContextOptions(base, groups).map((o) => [
        o.label,
        o.groupId,
        o.canDeploy,
      ]),
    ).toEqual([
      ["Organización · Acme", null, false],
      ["Grupo Finanzas · Acme", GROUP, false],
    ]);
  });

  it("marks the cascaded groups writable when the organization flag writes (CR-003)", () => {
    const base = profile();
    base.memberships[0]!.groups = [];
    const groups = new Map([[ORG_A, [{ id: GROUP, name: "Finanzas" }]]]);
    expect(modelsContextOptions(base, groups).map((o) => o.canDeploy)).toEqual([
      true,
      true,
    ]);
  });

  it("does not duplicate a member group nor list groups without organization read (CR-003)", () => {
    const base = profile();
    const groups = new Map([[ORG_A, [{ id: GROUP, name: "Finanzas" }]]]);
    expect(modelsContextOptions(base, groups)).toHaveLength(2);
    base.memberships[0]!.permissions = NO_PERMISSIONS;
    base.memberships[0]!.groups = [];
    expect(modelsContextOptions(base, groups)).toEqual([]);
  });

  it("selects from the URL, falling back to the first option on anything odd", () => {
    const options = modelsContextOptions(profile());
    const pick = (query: string) =>
      selectedModelsContext(options, new URLSearchParams(query))?.value;
    expect(pick(`organizationId=${ORG_A}&groupId=${GROUP}`)).toBe(
      `group:${ORG_A}:${GROUP}`,
    );
    expect(pick(`organizationId=${ORG_A}`)).toBe(`org:${ORG_A}`);
    // Another organization, a malformed id or nothing: the default.
    expect(pick(`organizationId=${ORG_B}`)).toBe(`org:${ORG_A}`);
    expect(pick("organizationId=not-a-uuid")).toBe(`org:${ORG_A}`);
    expect(pick("")).toBe(`org:${ORG_A}`);
    expect(selectedModelsContext([], new URLSearchParams())).toBeUndefined();
  });
});
