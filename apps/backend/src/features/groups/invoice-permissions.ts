import type { Prisma } from "../../generated/prisma/client.js";

// Authorization rules derived from six flags (four invoice flags plus the two
// models flags, `deployModels` and `readModels`) stored per user on the
// organization membership and on the group membership. The role of a member
// (ADMIN included) and the platform administrator status never grant any of
// them, and no invoice flag implies another one: delete-own and delete-others
// are evaluated against the creator of each invoice. The only exception for
// the models flags (MLOPS-08) is that WRITE implies READ in the *effective*
// result: `deployModels` is the write flag and the effective `readModels` is
// `readModels || deployModels`, computed here and never stored. The only
// exception for invoices is the read-only administrator access of the invoice
// read service (CR-009), which never goes through these flags.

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
 * Group scope is the organization flags OR the group flags (the group flags
 * only count with a group membership, but the organization flags always apply
 * to every group of the organization); organization scope uses the
 * organization flags only. The effective `readModels` also covers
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
  const organization = organizationMembership.permissions;
  if (input.scope === "organization" || !groupMembership) {
    return withWriteImpliesRead(pick(organization));
  }
  const group = groupMembership.permissions;
  return withWriteImpliesRead({
    readInvoices: organization.readInvoices || group.readInvoices,
    createInvoices: organization.createInvoices || group.createInvoices,
    deleteOwnInvoices:
      organization.deleteOwnInvoices || group.deleteOwnInvoices,
    deleteOthersInvoices:
      organization.deleteOthersInvoices || group.deleteOthersInvoices,
    deployModels: organization.deployModels || group.deployModels,
    readModels: organization.readModels || group.readModels,
  });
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

export interface ScopePermissions {
  /** Organization-level flags only (what the organization membership grants). */
  organization: InvoicePermissions;
  /** Effective flags in the requested scope (organization OR group flags). */
  effective: InvoicePermissions;
}

/**
 * Loads the organization, the onboarding state and both memberships once and
 * resolves both the organization-level and the effective permissions of the
 * requested scope. For `groupId: null` both are the same. The reads are
 * sequential on purpose: an interactive transaction owns one connection, so
 * concurrent reads would only queue.
 */
export async function loadScopePermissions(
  database: Prisma.TransactionClient,
  input: { userId: string; organizationId: string; groupId: string | null },
): Promise<ScopePermissions> {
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
  const groupMembership =
    input.groupId === null
      ? null
      : await database.groupMembership.findFirst({
          where: {
            userId: input.userId,
            organizationId: input.organizationId,
            groupId: input.groupId,
          },
          select: PERMISSION_SELECT,
        });

  const base = {
    organizationEnabled: organization?.enabled === true,
    onboardingComplete: user !== null && !user.mustChangePassword,
    organizationMembership: organizationMembership && {
      permissions: pick(organizationMembership),
    },
  };
  const organizationScope = resolveEffectivePermissions({
    ...base,
    groupMembership: null,
    scope: "organization",
  });
  if (input.groupId === null) {
    return { organization: organizationScope, effective: organizationScope };
  }
  return {
    organization: organizationScope,
    effective: resolveEffectivePermissions({
      ...base,
      groupMembership: groupMembership && {
        permissions: pick(groupMembership),
      },
      scope: "group",
    }),
  };
}

/**
 * Single source of effective permissions for profile, invoices and tokens:
 * loads the organization, the onboarding state and both memberships, then
 * calls the pure resolver. It never looks at roles or platform status.
 */
export async function loadEffectivePermissions(
  database: Prisma.TransactionClient,
  input: { userId: string; organizationId: string; groupId: string | null },
): Promise<InvoicePermissions> {
  return (await loadScopePermissions(database, input)).effective;
}
