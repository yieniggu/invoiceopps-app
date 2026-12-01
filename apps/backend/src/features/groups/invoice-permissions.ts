import type { Prisma } from "../../generated/prisma/client.js";

// Authorization rules derived from six flags (four invoice flags plus the two
// models flags, `deployModels` and `readModels`) stored per user on the
// organization membership and on the group membership. Each level applies only
// to its own scope: the organization flags to the organization scope (invoices
// without a group, the org-<id> MLflow workspace), the group flags to that
// group, and only for a member of it. The role of a member
// (ADMIN included) and the platform administrator status never grant any of
// them, and no invoice flag implies another one: delete-own and delete-others
// are evaluated against the creator of each invoice. The only exception for
// the models flags (MLOPS-08) is that WRITE implies READ in the *effective*
// result: `deployModels` is the write flag and the effective `readModels` is
// `readModels || deployModels`, computed here and never stored. The only
// exception is the read-only administrator access (CR-009): an organization
// ADMIN (and, for invoices only, the platform administrator) reads every
// invoice and, for an ADMIN, every MLflow context of the organization through
// a session, without these flags (see invoices/services.ts and
// api-tokens/mlflow-access.ts).

export interface InvoicePermissions {
  readInvoices: boolean;
  createInvoices: boolean;
  deleteOwnInvoices: boolean;
  deleteOthersInvoices: boolean;
  /**
   * WRITE access to models (MLOPS-05/08): may deploy registered models, toggle
   * inference and log experiments and models to MLflow in the scope.
   */
  deployModels: boolean;
  /**
   * READ access to models (MLOPS-08). Stored as granted; in an effective
   * result it is also true whenever `deployModels` is (write implies read).
   */
  readModels: boolean;
}

/**
 * Body of a permissions replacement (PUT): the four invoice flags are always
 * given; each models flag may be omitted and then keeps its stored value.
 */
export type InvoicePermissionsUpdate = Omit<
  InvoicePermissions,
  "deployModels" | "readModels"
> & {
  deployModels?: boolean;
  readModels?: boolean;
};

export const NO_INVOICE_PERMISSIONS: Readonly<InvoicePermissions> =
  Object.freeze({
    readInvoices: false,
    createInvoices: false,
    deleteOwnInvoices: false,
    deleteOthersInvoices: false,
    deployModels: false,
    readModels: false,
  });

export type InvoiceScope = "organization" | "group";

export interface EffectivePermissionsInput {
  organizationEnabled: boolean;
  onboardingComplete: boolean;
  organizationMembership: { permissions: InvoicePermissions } | null;
  groupMembership: { permissions: InvoicePermissions } | null;
  scope: InvoiceScope;
}

/**
 * Organization scope uses the organization flags only; group scope uses the
 * group membership flags only. Organization flags never reach a group: without
 * a group membership the group scope grants nothing, whatever the
 * organization flags say. The effective `readModels` also covers
 * `deployModels` (write implies read). A disabled organization, a pending
 * onboarding or a missing organization membership grants nothing.
 */
export function resolveEffectivePermissions(
  input: EffectivePermissionsInput,
): InvoicePermissions {
  const { organizationMembership, groupMembership } = input;
  if (
    !input.organizationEnabled ||
    !input.onboardingComplete ||
    !organizationMembership
  ) {
    return { ...NO_INVOICE_PERMISSIONS };
  }
  if (input.scope === "organization") {
    return withWriteImpliesRead(pick(organizationMembership.permissions));
  }
  if (!groupMembership) return { ...NO_INVOICE_PERMISSIONS };
  return withWriteImpliesRead(pick(groupMembership.permissions));
}

/** Effective models read: granted explicitly or implied by write. */
function withWriteImpliesRead(flags: InvoicePermissions): InvoicePermissions {
  return { ...flags, readModels: flags.readModels || flags.deployModels };
}

function pick(flags: InvoicePermissions): InvoicePermissions {
  return {
    readInvoices: flags.readInvoices,
    createInvoices: flags.createInvoices,
    deleteOwnInvoices: flags.deleteOwnInvoices,
    deleteOthersInvoices: flags.deleteOthersInvoices,
    deployModels: flags.deployModels,
    readModels: flags.readModels,
  };
}

/** Own invoices need deleteOwn, anyone else's need deleteOthers. */
export function canDeleteInvoice(
  effective: InvoicePermissions,
  creatorUserId: string,
  actorUserId: string,
): boolean {
  return creatorUserId === actorUserId
    ? effective.deleteOwnInvoices
    : effective.deleteOthersInvoices;
}

export const PERMISSION_SELECT = {
  readInvoices: true,
  createInvoices: true,
  deleteOwnInvoices: true,
  deleteOthersInvoices: true,
  deployModels: true,
  readModels: true,
} as const;

/** Extracts the six flags from any row that carries them. */
export function permissionsOf(row: InvoicePermissions): InvoicePermissions {
  return pick(row);
}

/** What the pure resolver needs besides the group membership. */
type ResolverBase = Omit<
  EffectivePermissionsInput,
  "groupMembership" | "scope"
>;

/**
 * Loads the organization, the onboarding state and the organization
 * membership. The reads are sequential on purpose: an interactive transaction
 * owns one connection, so concurrent reads would only queue.
 */
async function loadResolverBase(
  database: Prisma.TransactionClient,
  input: { userId: string; organizationId: string },
): Promise<ResolverBase> {
  const organization = await database.organization.findUnique({
    where: { id: input.organizationId },
    select: { enabled: true },
  });
  const user = await database.user.findUnique({
    where: { id: input.userId },
    select: { mustChangePassword: true },
  });
  const organizationMembership =
    await database.organizationMembership.findUnique({
      where: {
        userId_organizationId: {
          userId: input.userId,
          organizationId: input.organizationId,
        },
      },
      select: PERMISSION_SELECT,
    });
  return {
    organizationEnabled: organization?.enabled === true,
    onboardingComplete: user !== null && !user.mustChangePassword,
    organizationMembership: organizationMembership && {
      permissions: pick(organizationMembership),
    },
  };
}

/**
 * Single source of effective permissions for profile, invoices and tokens:
 * loads the organization, the onboarding state and the memberships, then
 * calls the pure resolver. It never looks at roles or platform status.
 */
export async function loadEffectivePermissions(
  database: Prisma.TransactionClient,
  input: { userId: string; organizationId: string; groupId: string | null },
): Promise<InvoicePermissions> {
  const base = await loadResolverBase(database, input);
  if (input.groupId === null) {
    return resolveEffectivePermissions({
      ...base,
      groupMembership: null,
      scope: "organization",
    });
  }
  const groupMembership = await database.groupMembership.findFirst({
    where: {
      userId: input.userId,
      organizationId: input.organizationId,
      groupId: input.groupId,
    },
    select: PERMISSION_SELECT,
  });
  return resolveEffectivePermissions({
    ...base,
    groupMembership: groupMembership && { permissions: pick(groupMembership) },
    scope: "group",
  });
}

/** The invoice scopes a user may read through its own flags (no role). */
export interface ReadableInvoiceScopes {
  /** The organization scope (invoices without a group). */
  organization: boolean;
  /** Groups the user is a member of whose own flags grant readInvoices. */
  groupIds: string[];
}

/**
 * The scopes where the user's effective `readInvoices` holds: the organization
 * scope by the organization flags, each member group by its own flags. Same
 * gates as `loadEffectivePermissions` (organization enabled, onboarding
 * complete, organization membership present). Bounded by the user's group
 * memberships in the organization.
 */
export async function loadReadableInvoiceScopes(
  database: Prisma.TransactionClient,
  input: { userId: string; organizationId: string },
): Promise<ReadableInvoiceScopes> {
  const base = await loadResolverBase(database, input);
  const organization = resolveEffectivePermissions({
    ...base,
    groupMembership: null,
    scope: "organization",
  });
  if (
    !base.organizationEnabled ||
    !base.onboardingComplete ||
    !base.organizationMembership
  ) {
    return { organization: false, groupIds: [] };
  }
  const groups = await database.groupMembership.findMany({
    where: {
      userId: input.userId,
      organizationId: input.organizationId,
      readInvoices: true,
    },
    orderBy: [{ groupId: "asc" }],
    select: { groupId: true },
  });
  return {
    organization: organization.readInvoices,
    groupIds: groups.map(({ groupId }) => groupId),
  };
}
