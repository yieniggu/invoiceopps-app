import {
  OrganizationRole,
  type Prisma,
} from "../../generated/prisma/client.js";
import { loadEffectivePermissions } from "../groups/invoice-permissions.js";
import type { MlflowScope } from "./scopes.js";

/**
 * MLflow access rule (MLOPS-01, scoped by MLOPS-08). What a user may do in a
 * context (the organization, or one group of it) comes from the models flags
 * of that context only:
 *
 * - read  = effective `readModels` (which `deployModels` implies);
 * - write = effective `deployModels`.
 *
 * The organization context uses the organization flags; a group context uses
 * the flags of the user's membership of that group, and grants nothing
 * without one (organization flags never reach a group, exactly like the
 * invoice flags, see `loadEffectivePermissions`). The platform administrator
 * status grants nothing. The only role-based widening is the read-only
 * administrator access (CR-009): with `administratorRead`, a session of an
 * organization ADMIN reads every context of its organization (write still
 * needs the flags). Tokens never pass it: a token is evaluated by its owner's
 * flags only. On top of that the user must be active (not deactivated, past
 * onboarding), the organization enabled AND its Models section on
 * (`mlEnabled`: MLflow is part of that section, so switching it off ends every
 * MLflow access of the organization), the organization membership present
 * and, for a group context, the group present in the organization.
 *
 * Used at emission (inside the serializable transaction, memberships locked),
 * at introspection (recomputed on every call, so a removal or a downgrade
 * takes effect on the app side immediately) and by the Models endpoints.
 */
export interface MlflowAccess {
  read: boolean;
  write: boolean;
}

export const NO_MLFLOW_ACCESS: Readonly<MlflowAccess> = Object.freeze({
  read: false,
  write: false,
});

export async function mlflowAccessOf(
  database: Prisma.TransactionClient,
  input: { userId: string; organizationId: string; groupId: string | null },
  options: { administratorRead?: boolean } = {},
): Promise<MlflowAccess> {
  const membership = await database.organizationMembership.findFirst({
    where: {
      userId: input.userId,
      organizationId: input.organizationId,
      user: { disabledAt: null, mustChangePassword: false },
      organization: { enabled: true, mlEnabled: true },
    },
    select: { id: true, role: true },
  });
  if (!membership) return { ...NO_MLFLOW_ACCESS };
  if (input.groupId !== null) {
    const group = await database.group.findFirst({
      where: { id: input.groupId, organizationId: input.organizationId },
      select: { id: true },
    });
    if (!group) return { ...NO_MLFLOW_ACCESS };
  }
  const effective = await loadEffectivePermissions(database, input);
  const administrator =
    options.administratorRead === true &&
    membership.role === OrganizationRole.ADMIN;
  return {
    read: effective.readModels || administrator,
    write: effective.deployModels,
  };
}

/**
 * The scopes a token may use right now: the stored ones intersected with the
 * owner's current access. Without read nothing survives (the token is
 * inactive); without write `mlflow:write` is dropped. Revocation is never
 * persisted: this is recomputed on every introspection.
 */
export function allowedMlflowScopes(
  access: MlflowAccess,
  stored: readonly MlflowScope[],
): MlflowScope[] {
  if (!access.read) return [];
  return stored.filter((scope) => scope === "mlflow:read" || access.write);
}
