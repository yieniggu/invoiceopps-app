import type { Prisma } from "../../generated/prisma/client.js";
import { ApiError } from "../../http/errors.js";
import { mlflowAccessOf } from "../api-tokens/mlflow-access.js";
import { lockMembershipsForInvoiceWrite } from "../groups/locks.js";
import type { ModelsContext } from "./types.js";

/** scopeKey of a deployment outside any group (mirrors the database CHECK). */
export const ORGANIZATION_SCOPE_KEY = "organization";

export function scopeKeyOf(context: ModelsContext) {
  return context.groupId ?? ORGANIZATION_SCOPE_KEY;
}

/** MLflow workspace of a context; built here, never taken from client input. */
export function workspaceOf(context: ModelsContext) {
  return context.groupId === null
    ? `org-${context.organizationId}`
    : `grp-${context.groupId}`;
}

export function notFound() {
  return new ApiError(404, "NOT_FOUND", "Not found");
}

/**
 * Authorizes one models operation inside the caller's transaction. Checks, in
 * this order, so nothing about another context leaks:
 *
 * 1. 404 for a non-member or a nonexistent organization (the platform
 *    administrator has no implicit membership), 404 for a group of another
 *    organization, 404 while the organization's `mlEnabled` flag is off: the
 *    feature simply does not exist for them;
 *    a group the actor is not a member of answers 404 too (organization
 *    flags never reach a group), except for an organization ADMIN, who reads
 *    every context of its organization (CR-009 read-only access);
 * 2. 403 unless the actor has the effective read of models in the context
 *    (`readModels`, implied by `deployModels`; the organization flags in the
 *    organization context, the group membership flags in a group), or is an
 *    organization ADMIN. This is the rule the MLflow gateway applies to the
 *    same workspace;
 * 3. for `deploy`, 403 unless the effective `deployModels` flag is set (the
 *    ADMIN role never grants it).
 *
 * The memberships are locked FOR SHARE, so a concurrent permission change or
 * removal serializes with the operation.
 */
export async function authorizeModelsContext(
  transaction: Prisma.TransactionClient,
  userId: string,
  context: ModelsContext,
  need: "read" | "deploy",
) {
  const { organizationMembership, groupMembership } =
    await lockMembershipsForInvoiceWrite(transaction, {
      userId,
      organizationId: context.organizationId,
      groupId: context.groupId,
    });
  if (!organizationMembership) throw notFound();
  const organization = await transaction.organization.findUnique({
    where: { id: context.organizationId },
    select: { mlEnabled: true },
  });
  if (!organization?.mlEnabled) throw notFound();
  if (context.groupId !== null) {
    const group = await transaction.group.findFirst({
      where: { id: context.groupId, organizationId: context.organizationId },
      select: { id: true },
    });
    if (!group) throw notFound();
  }
  // Models endpoints only accept a session, so the read-only administrator
  // access applies here.
  const access = await mlflowAccessOf(
    transaction,
    {
      userId,
      organizationId: context.organizationId,
      groupId: context.groupId,
    },
    { administratorRead: true },
  );
  if (context.groupId !== null && !groupMembership && !access.read) {
    throw notFound();
  }
  if (!access.read) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Models are not available to you here",
    );
  }
  if (need === "deploy" && !access.write) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Deploying models in this scope is not allowed",
    );
  }
}
