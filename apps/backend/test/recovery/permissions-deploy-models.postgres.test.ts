import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { createAuthService } from "../../src/auth.js";
import { createDatabase } from "../../src/database.js";
import { membershipFixtures } from "./membership-fixtures.js";
import { recoveryTestDatabaseUrl } from "./recovery-target.js";

// CR-510: a permissions PUT that omits deployModels leaves it unchanged.
const url = recoveryTestDatabaseUrl();
const client = new pg.Client({ connectionString: url });
const database = createDatabase(url);
const prisma = database.prisma;
const auth = createAuthService(prisma);
const app = createApp(database, auth);
const f = membershipFixtures({ prisma, client, auth, app, url });

beforeAll(async () => {
  await client.connect();
});
afterAll(async () => {
  await client.end();
  await prisma.$disconnect();
});

const FOUR = {
  readInvoices: true,
  createInvoices: true,
  deleteOwnInvoices: false,
  deleteOthersInvoices: false,
};

/** An org ADMIN, two members of the organization and of its group, with deployModels already ON. */
async function world() {
  const s = await f.scenario();
  const second = await f.makeUser("Second");
  await f.join(second.id, s.org.id, "USER", { deployModels: true });
  await prisma.organizationMembership.update({
    where: {
      userId_organizationId: { userId: s.member.id, organizationId: s.org.id },
    },
    data: { deployModels: true },
  });
  for (const user of [s.member, second]) {
    await f.addToGroup(s.group.id, user.id, s.org.id, { deployModels: true });
  }
  return { ...s, second, adminCookie: await f.cookieFor(s.admin) };
}
type World = Awaited<ReturnType<typeof world>>;

const orgFlag = async (s: World, userId: string) =>
  (
    await prisma.organizationMembership.findUniqueOrThrow({
      where: { userId_organizationId: { userId, organizationId: s.org.id } },
    })
  ).deployModels;
const groupFlag = async (s: World, userId: string) =>
  (
    await prisma.groupMembership.findUniqueOrThrow({
      where: { groupId_userId: { groupId: s.group.id, userId } },
    })
  ).deployModels;
const latestAudit = (s: World, userId: string, groupId: string | null) =>
  prisma.platformAdministrativeAuditEvent.findFirstOrThrow({
    where: {
      type: "MEMBERSHIP_PERMISSIONS_CHANGED",
      targetUserId: userId,
      organizationId: s.org.id,
      groupId,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

describe("PUT permissions without deployModels keeps it (CR-510)", () => {
  it("organization, single: unchanged when omitted, changed when explicit", async () => {
    const s = await world();
    const path = `/organizations/${s.org.id}/memberships/${s.member.id}/permissions`;

    const omitted = await f.call("put", path, s.adminCookie, {
      permissions: { ...FOUR, readInvoices: false },
    });
    expect(omitted.status).toBe(200);
    expect(omitted.body.membership.permissions).toMatchObject({
      readInvoices: false,
      deployModels: true,
    });
    expect(await orgFlag(s, s.member.id)).toBe(true);
    // The audit row carries the effective (unchanged) value, not null.
    expect((await latestAudit(s, s.member.id, null)).deployModels).toBe(true);

    const explicit = await f.call("put", path, s.adminCookie, {
      permissions: { ...FOUR, deployModels: false },
    });
    expect(explicit.body.membership.permissions.deployModels).toBe(false);
    expect(await orgFlag(s, s.member.id)).toBe(false);
    expect((await latestAudit(s, s.member.id, null)).deployModels).toBe(false);

    // Omitted again: stays false (it is not reset to anything, it is kept).
    await f.call("put", path, s.adminCookie, { permissions: FOUR });
    expect(await orgFlag(s, s.member.id)).toBe(false);
  });

  it("organization, bulk: every listed member keeps its own value", async () => {
    const s = await world();
    await prisma.organizationMembership.update({
      where: {
        userId_organizationId: {
          userId: s.second.id,
          organizationId: s.org.id,
        },
      },
      data: { deployModels: false },
    });

    const response = await f.call(
      "put",
      `/organizations/${s.org.id}/memberships/permissions`,
      s.adminCookie,
      { userIds: [s.member.id, s.second.id], permissions: FOUR },
    );

    expect(response.status).toBe(200);
    expect(await orgFlag(s, s.member.id)).toBe(true);
    expect(await orgFlag(s, s.second.id)).toBe(false);
    expect((await latestAudit(s, s.member.id, null)).deployModels).toBe(true);
    expect((await latestAudit(s, s.second.id, null)).deployModels).toBe(false);
  });

  it("group, single: unchanged when omitted, changed when explicit", async () => {
    const s = await world();
    const path = `/organizations/${s.org.id}/groups/${s.group.id}/memberships/${s.member.id}/permissions`;

    const omitted = await f.call("put", path, s.adminCookie, {
      permissions: FOUR,
    });
    expect(omitted.status).toBe(200);
    expect(omitted.body.membership.permissions.deployModels).toBe(true);
    expect(await groupFlag(s, s.member.id)).toBe(true);
    expect((await latestAudit(s, s.member.id, s.group.id)).deployModels).toBe(
      true,
    );

    await f.call("put", path, s.adminCookie, {
      permissions: { ...FOUR, deployModels: false },
    });
    expect(await groupFlag(s, s.member.id)).toBe(false);
  });

  it("group, bulk: every listed member keeps its own value", async () => {
    const s = await world();
    await prisma.groupMembership.update({
      where: { groupId_userId: { groupId: s.group.id, userId: s.second.id } },
      data: { deployModels: false },
    });

    const response = await f.call(
      "put",
      `/organizations/${s.org.id}/groups/${s.group.id}/memberships/permissions`,
      s.adminCookie,
      { userIds: [s.member.id, s.second.id], permissions: FOUR },
    );

    expect(response.status).toBe(200);
    expect(await groupFlag(s, s.member.id)).toBe(true);
    expect(await groupFlag(s, s.second.id)).toBe(false);
    expect((await latestAudit(s, s.second.id, s.group.id)).deployModels).toBe(
      false,
    );
  });

  it("creating a membership without the flag still means false", async () => {
    const s = await world();
    const user = await f.makeUser("Created");
    const created = await f.call(
      "post",
      `/organizations/${s.org.id}/memberships`,
      s.adminCookie,
      { rut: user.rut, role: "USER", permissions: FOUR },
    );
    expect(created.status).toBe(201);
    expect(created.body.membership.permissions.deployModels).toBe(false);
  });
});

// MLOPS-08: readModels behaves like deployModels in the permissions API.
const readOrgFlag = async (s: World, userId: string) =>
  (
    await prisma.organizationMembership.findUniqueOrThrow({
      where: { userId_organizationId: { userId, organizationId: s.org.id } },
    })
  ).readModels;
const readGroupFlag = async (s: World, userId: string) =>
  (
    await prisma.groupMembership.findUniqueOrThrow({
      where: { groupId_userId: { groupId: s.group.id, userId } },
    })
  ).readModels;

describe("readModels in the permissions API (MLOPS-08 AC-07)", () => {
  it("organization, single: unchanged when omitted, changed when explicit, audited as stored", async () => {
    const s = await world();
    const path = `/organizations/${s.org.id}/memberships/${s.member.id}/permissions`;

    const granted = await f.call("put", path, s.adminCookie, {
      permissions: { ...FOUR, readModels: true },
    });
    expect(granted.status).toBe(200);
    expect(granted.body.membership.permissions.readModels).toBe(true);
    expect(await readOrgFlag(s, s.member.id)).toBe(true);
    expect((await latestAudit(s, s.member.id, null)).readModels).toBe(true);

    const omitted = await f.call("put", path, s.adminCookie, {
      permissions: { ...FOUR, readInvoices: false },
    });
    expect(omitted.body.membership.permissions).toMatchObject({
      readInvoices: false,
      readModels: true,
      deployModels: true,
    });
    expect(await readOrgFlag(s, s.member.id)).toBe(true);
    expect((await latestAudit(s, s.member.id, null)).readModels).toBe(true);

    const revoked = await f.call("put", path, s.adminCookie, {
      permissions: { ...FOUR, readModels: false },
    });
    expect(revoked.body.membership.permissions.readModels).toBe(false);
    expect(await readOrgFlag(s, s.member.id)).toBe(false);
    expect((await latestAudit(s, s.member.id, null)).readModels).toBe(false);
    // Write is untouched by a read change.
    expect(await orgFlag(s, s.member.id)).toBe(true);
  });

  it("organization, bulk: every listed member keeps its own readModels unless sent", async () => {
    const s = await world();
    await prisma.organizationMembership.update({
      where: {
        userId_organizationId: {
          userId: s.member.id,
          organizationId: s.org.id,
        },
      },
      data: { readModels: true },
    });
    const path = `/organizations/${s.org.id}/memberships/permissions`;

    const omitted = await f.call("put", path, s.adminCookie, {
      userIds: [s.member.id, s.second.id],
      permissions: FOUR,
    });
    expect(omitted.status).toBe(200);
    expect(await readOrgFlag(s, s.member.id)).toBe(true);
    expect(await readOrgFlag(s, s.second.id)).toBe(false);

    const sent = await f.call("put", path, s.adminCookie, {
      userIds: [s.member.id, s.second.id],
      permissions: { ...FOUR, readModels: true },
    });
    expect(sent.status).toBe(200);
    expect(await readOrgFlag(s, s.member.id)).toBe(true);
    expect(await readOrgFlag(s, s.second.id)).toBe(true);
    expect((await latestAudit(s, s.second.id, null)).readModels).toBe(true);
  });

  it("group, single and bulk: same semantics, audited with the group", async () => {
    const s = await world();
    const single = `/organizations/${s.org.id}/groups/${s.group.id}/memberships/${s.member.id}/permissions`;
    const bulk = `/organizations/${s.org.id}/groups/${s.group.id}/memberships/permissions`;

    const granted = await f.call("put", single, s.adminCookie, {
      permissions: { ...FOUR, readModels: true },
    });
    expect(granted.body.membership.permissions.readModels).toBe(true);
    expect(await readGroupFlag(s, s.member.id)).toBe(true);
    expect((await latestAudit(s, s.member.id, s.group.id)).readModels).toBe(
      true,
    );

    const omitted = await f.call("put", bulk, s.adminCookie, {
      userIds: [s.member.id, s.second.id],
      permissions: FOUR,
    });
    expect(omitted.status).toBe(200);
    expect(await readGroupFlag(s, s.member.id)).toBe(true);
    expect(await readGroupFlag(s, s.second.id)).toBe(false);
  });

  it("creating a membership defaults readModels to false and takes it when given", async () => {
    const s = await world();
    const bare = await f.makeUser("Bare");
    const created = await f.call(
      "post",
      `/organizations/${s.org.id}/memberships`,
      s.adminCookie,
      { rut: bare.rut, role: "USER", permissions: FOUR },
    );
    expect(created.status).toBe(201);
    expect(created.body.membership.permissions.readModels).toBe(false);

    const reader = await f.makeUser("Reader");
    const withFlag = await f.call(
      "post",
      `/organizations/${s.org.id}/memberships`,
      s.adminCookie,
      {
        rut: reader.rut,
        role: "USER",
        permissions: { ...FOUR, readModels: true },
      },
    );
    expect(withFlag.status).toBe(201);
    expect(withFlag.body.membership.permissions.readModels).toBe(true);
  });

  it("exposes readModels in the profile as stored and effective (write implies read in effective)", async () => {
    const s = await world();
    await prisma.groupMembership.update({
      where: { groupId_userId: { groupId: s.group.id, userId: s.member.id } },
      data: { deployModels: false, readModels: false },
    });
    await prisma.organizationMembership.update({
      where: {
        userId_organizationId: {
          userId: s.member.id,
          organizationId: s.org.id,
        },
      },
      data: { deployModels: true, readModels: false },
    });

    const profile = await f.call(
      "get",
      "/auth/profile",
      await f.cookieFor(s.member),
    );

    const membership = profile.body.profile.memberships[0];
    expect(membership.permissions).toMatchObject({
      deployModels: true,
      readModels: false,
    });
    expect(membership.groups[0].permissions.readModels).toBe(false);
    // Organization flags never reach a group: effective follows the group flags.
    expect(membership.groups[0].effective).toMatchObject({
      deployModels: false,
      readModels: false,
    });

    // Write implies read in the effective permissions of the group.
    await prisma.groupMembership.update({
      where: { groupId_userId: { groupId: s.group.id, userId: s.member.id } },
      data: { deployModels: true, readModels: false },
    });
    const regranted = await f.call(
      "get",
      "/auth/profile",
      await f.cookieFor(s.member),
    );
    const group = regranted.body.profile.memberships[0].groups[0];
    expect(group.permissions.readModels).toBe(false);
    expect(group.effective).toMatchObject({
      deployModels: true,
      readModels: true,
    });
  });
});
