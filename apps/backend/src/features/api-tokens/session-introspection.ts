import type { RequestHandler } from "express";
import { z } from "zod";

import {
  OrganizationRole,
  type Prisma,
  type PrismaClient,
} from "../../generated/prisma/client.js";
import { ApiError, parseWith } from "../../http/errors.js";
import { logEvent } from "../../http/logging.js";
import {
  NO_INVOICE_PERMISSIONS,
  resolveEffectivePermissions,
} from "../groups/invoice-permissions.js";
import {
  ACTIVE_CACHE_TTL_SECONDS,
  INACTIVE_CACHE_TTL_SECONDS,
} from "./introspection.js";
import { hashTokenSecret } from "./secret.js";

/** Path of the private session introspection endpoint; never part of the public API. */
export const SESSION_INTROSPECTION_PATH = "/internal/sessions/introspect";

export const SessionIntrospectRequestSchema = z.object({
  sessionToken: z.string().min(1).max(512),
});

export interface SessionMlflowContext {
  organizationId: string;
  groupId: string | null;
  /** Human readable name for the gateway's context picker. */
  label: string;
  /**
   * Whether the user may write (log experiments and models) in this context:
   * the effective `deployModels` flag. Every listed context is readable.
   */
  canWrite: boolean;
}

export type SessionIntrospectResult =
  | {
      active: true;
      userId: string;
      contexts: SessionMlflowContext[];
      cacheTtlSeconds: number;
    }
  | { active: false; cacheTtlSeconds: number };

const INACTIVE: SessionIntrospectResult = {
  active: false,
  cacheTtlSeconds: INACTIVE_CACHE_TTL_SECONDS,
};

export interface SessionIntrospectionService {
  /**
   * Resolves the raw value of the MLflow-only child session token (the
   * gateway's cookie; an app session token never resolves here). Active only
   * while the child is unexpired, its parent app session is alive, and the
   * user is enabled, past onboarding, with at least one context where they
   * have effective read of models (the same rule as token issuance, see
   * `mlflowAccessOf`; an organization with the Models section off, mlEnabled,
   * offers none). Contexts are recomputed on every call, so a revoked flag
   * disappears at the next introspection: the organization when the
   * organization flags grant read, and each group the user is a member of
   * whose own flags grant read (organization flags never reach a group). An
   * organization ADMIN additionally reads (CR-009, read-only) its
   * organization and every group of it. Each context carries `canWrite`, which
   * only the flags of that context grant. Every other case is the same
   * `{ active: false }`.
   */
  introspect(sessionToken: string): Promise<SessionIntrospectResult>;
}

/** What the MLflow contexts of a user are computed from. */
export const MLFLOW_USER_SELECT = {
  id: true,
  disabledAt: true,
  mustChangePassword: true,
  memberships: {
    where: { organization: { enabled: true, mlEnabled: true } },
    orderBy: [{ organizationId: "asc" }],
    select: {
      role: true,
      readModels: true,
      deployModels: true,
      organization: {
        select: {
          id: true,
          name: true,
        },
      },
      // Only the groups the user belongs to are loaded here. The full group
      // list of an organization is loaded separately, and only for the
      // organizations the user administers (`loadOrganizationGroups`).
      groupMemberships: {
        select: {
          groupId: true,
          readModels: true,
          deployModels: true,
          group: { select: { id: true, name: true } },
        },
      },
    },
  },
} as const satisfies Prisma.UserSelect;

export type MlflowUserState = Prisma.UserGetPayload<{
  select: typeof MLFLOW_USER_SELECT;
}>;

/**
 * Most groups of one organization offered as read-only contexts to an
 * organization ADMIN. Beyond it the list is truncated in a stable
 * order (name, then id) and a `mlflow_org_groups_truncated` warning is logged
 * (once per organization per window);
 * introspection never fails because of it.
 */
export const MLFLOW_ORG_GROUPS_CAP = 200;

/**
 * The truncation warning is logged at most once per organization in this
 * window (introspection of an ADMIN is frequent, the cap does not change
 * between calls). In memory and per process; expired entries are pruned on
 * each check, so the map holds at most the organizations warned about within
 * the window.
 */
export const MLFLOW_TRUNCATION_LOG_WINDOW_MS = 10 * 60 * 1000;

const truncationLoggedAt = new Map<string, number>();

/** Test hook: forgets which organizations were already warned about. */
export function resetMlflowTruncationLog() {
  truncationLoggedAt.clear();
}

/** True (and records it) when the organization was not warned about in the window. */
function shouldLogTruncation(organizationId: string, nowMs: number) {
  for (const [id, at] of truncationLoggedAt) {
    if (nowMs - at >= MLFLOW_TRUNCATION_LOG_WINDOW_MS) {
      truncationLoggedAt.delete(id);
    }
  }
  if (truncationLoggedAt.has(organizationId)) return false;
  truncationLoggedAt.set(organizationId, nowMs);
  return true;
}

export interface OrganizationGroup {
  id: string;
  name: string;
}

/** Groups to offer per organization id, for organizations the user administers. */
export type OrganizationGroups = ReadonlyMap<
  string,
  readonly OrganizationGroup[]
>;

interface ModelsFlags {
  readModels: boolean;
  deployModels: boolean;
}

/**
 * The effective models access of a context, from the same resolver as
 * everywhere: the organization flags for the organization, the group
 * membership flags for a group (nothing without a membership).
 */
function effectiveModelsAccess(
  organization: ModelsFlags,
  group: ModelsFlags | null,
  scope: "organization" | "group",
) {
  const effective = resolveEffectivePermissions({
    organizationEnabled: true,
    onboardingComplete: true,
    organizationMembership: {
      permissions: { ...NO_INVOICE_PERMISSIONS, ...pickFlags(organization) },
    },
    groupMembership: group && {
      permissions: { ...NO_INVOICE_PERMISSIONS, ...pickFlags(group) },
    },
    scope,
  });
  return { read: effective.readModels, write: effective.deployModels };
}

const pickFlags = ({ readModels, deployModels }: ModelsFlags) => ({
  readModels,
  deployModels,
});

const byNameThenId = (a: OrganizationGroup, b: OrganizationGroup) =>
  a.name < b.name
    ? -1
    : a.name > b.name
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0;

/**
 * The capped organization list first (its order), then the member groups it
 * does not already contain, by name then id: a group the user belongs to is
 * never lost to the cap.
 */
function withMemberGroups(
  capped: readonly OrganizationGroup[],
  memberGroups: readonly OrganizationGroup[],
): readonly OrganizationGroup[] {
  const seen = new Set(capped.map((group) => group.id));
  const extra = memberGroups
    .filter((group) => !seen.has(group.id))
    .sort(byNameThenId);
  return extra.length === 0 ? capped : [...capped, ...extra];
}

const administers = (membership: MlflowUserState["memberships"][number]) =>
  membership.role === OrganizationRole.ADMIN;

/**
 * Loads the groups of the organizations the user administers (the only case
 * where groups beyond their own memberships become reachable, read-only), at
 * most `MLFLOW_ORG_GROUPS_CAP` per organization, ordered by name then id. A
 * user who administers no organization costs no group query.
 */
export async function loadOrganizationGroups(
  prisma: { group: Pick<PrismaClient["group"], "findMany" | "count"> },
  user: MlflowUserState,
  now: () => number = Date.now,
): Promise<OrganizationGroups> {
  const result = new Map<string, readonly OrganizationGroup[]>();
  if (user.disabledAt || user.mustChangePassword) return result;
  await Promise.all(
    user.memberships.filter(administers).map(async ({ organization }) => {
      const rows = await prisma.group.findMany({
        where: { organizationId: organization.id },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: MLFLOW_ORG_GROUPS_CAP + 1,
        select: { id: true, name: true },
      });
      if (
        rows.length > MLFLOW_ORG_GROUPS_CAP &&
        shouldLogTruncation(organization.id, now())
      ) {
        // Observable truncation: how many contexts the ADMIN does not get
        // (one count, only when the cap is exceeded and the organization was
        // not warned about in the last window). The cap is documented in the
        // README; the member groups of the user are never cut.
        const total = await prisma.group.count({
          where: { organizationId: organization.id },
        });
        logEvent("warn", "mlflow_org_groups_truncated", {
          feature: "mlflow",
          organizationId: organization.id,
          targetUserId: user.id,
          threshold: MLFLOW_ORG_GROUPS_CAP,
          totalCount: total,
          hiddenCount: total - MLFLOW_ORG_GROUPS_CAP,
        });
      }
      result.set(organization.id, rows.slice(0, MLFLOW_ORG_GROUPS_CAP));
    }),
  );
  return result;
}

/**
 * The contexts of an eligible user, each with `canWrite`; empty for a disabled
 * or onboarding user. Only readable contexts are listed: the organization when
 * its flags grant read, and the member groups whose own flags grant read. An
 * organization ADMIN reads its organization and every group of it
 * (`organizationGroups`, loaded by `loadOrganizationGroups`, capped; the
 * user's own member groups are added to it), with `canWrite` still from the
 * flags of each context. Without `organizationGroups` only member groups are
 * considered, which is all the "does this user have any access" checks need.
 */
export function mlflowContextsOf(
  user: MlflowUserState,
  organizationGroups: OrganizationGroups = new Map(),
) {
  const contexts: SessionMlflowContext[] = [];
  if (user.disabledAt || user.mustChangePassword) return contexts;
  for (const membership of user.memberships) {
    const { organization } = membership;
    const administrator = administers(membership);
    const organizationAccess = effectiveModelsAccess(
      membership,
      null,
      "organization",
    );
    if (organizationAccess.read || administrator) {
      contexts.push({
        organizationId: organization.id,
        groupId: null,
        label: organization.name,
        canWrite: organizationAccess.write,
      });
    }
    const flagsByGroup = new Map(
      membership.groupMemberships.map((row) => [row.groupId, row]),
    );
    const memberGroups = membership.groupMemberships.map((row) => row.group);
    const candidates: readonly OrganizationGroup[] = administrator
      ? withMemberGroups(
          organizationGroups.get(organization.id) ?? [],
          memberGroups,
        )
      : [...memberGroups].sort(byNameThenId);
    for (const group of candidates) {
      const access = effectiveModelsAccess(
        membership,
        flagsByGroup.get(group.id) ?? null,
        "group",
      );
      if (!access.read && !administrator) continue;
      contexts.push({
        organizationId: organization.id,
        groupId: group.id,
        label: `${organization.name} / ${group.name}`,
        canWrite: access.write,
      });
    }
  }
  return contexts;
}

export function createSessionIntrospectionService(
  prisma: PrismaClient,
  now: () => Date = () => new Date(),
): SessionIntrospectionService {
  return {
    async introspect(sessionToken) {
      const child = await prisma.mlflowSession.findUnique({
        where: { tokenHash: hashTokenSecret(sessionToken) },
        select: {
          expiresAt: true,
          session: { select: { expiresAt: true } },
          user: { select: MLFLOW_USER_SELECT },
        },
      });
      const at = now();
      if (!child || child.expiresAt <= at || child.session.expiresAt <= at) {
        return INACTIVE;
      }
      const contexts = mlflowContextsOf(
        child.user,
        await loadOrganizationGroups(prisma, child.user),
      );
      if (contexts.length === 0) return INACTIVE;
      return {
        active: true,
        userId: child.user.id,
        contexts,
        cacheTtlSeconds: ACTIVE_CACHE_TTL_SECONDS,
      };
    },
  };
}

export function createSessionIntrospectionHandler(
  service: SessionIntrospectionService | undefined,
): RequestHandler {
  return async (request, response) => {
    if (!service) throw new ApiError(401, "UNAUTHENTICATED", "Unauthenticated");
    const { sessionToken } = parseWith(
      SessionIntrospectRequestSchema,
      request.body,
      "Invalid introspection request",
    );
    const result = await service.introspect(sessionToken);
    response.setHeader(
      "Cache-Control",
      `private, max-age=${result.cacheTtlSeconds}`,
    );
    response.status(200).json(result);
  };
}
