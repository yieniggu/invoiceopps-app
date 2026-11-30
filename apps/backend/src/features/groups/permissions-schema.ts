import { z } from "zod";

const flag = z.boolean();

/**
 * The six stored flags of one membership (four invoice flags, `deployModels`
 * as the models WRITE flag and `readModels` as the models READ flag); none
 * implies another in storage (the effective read also covers write, see
 * invoice-permissions.ts). The two models flags default to false when a
 * CREATE request omits them (a new membership has no history); a PUT
 * replacement uses InvoicePermissionsUpdateSchema, where omitting them means
 * "unchanged".
 */
export const InvoicePermissionsSchema = z
  .object({
    readInvoices: flag,
    createInvoices: flag,
    deleteOwnInvoices: flag,
    deleteOthersInvoices: flag,
    deployModels: flag.default(false),
    readModels: flag.default(false),
  })
  .strict()
  .meta({
    id: "InvoicePermissions",
    description:
      "Six flags of one membership (readInvoices, createInvoices, deleteOwnInvoices, deleteOthersInvoices, deployModels, which allows writing and deploying models, and readModels, which allows viewing models); no role grants any of them. In effective permissions deployModels also implies reading models. deployModels and readModels may be omitted when a membership is created and then mean false; a PUT replacement may omit them and then keeps the current values.",
  });

/**
 * Permissions of a PUT replacement. Same flags, but an omitted `deployModels`
 * or `readModels` means "unchanged" (it is NOT reset to false): a client that
 * predates a flag must not silently revoke it by replacing the four invoice
 * flags.
 */
export const InvoicePermissionsUpdateSchema = z
  .object({
    readInvoices: flag,
    createInvoices: flag,
    deleteOwnInvoices: flag,
    deleteOthersInvoices: flag,
    deployModels: flag.optional(),
    readModels: flag.optional(),
  })
  .strict()
  .meta({
    id: "InvoicePermissionsUpdate",
    description:
      "Permissions of a replacement (PUT): the four invoice flags are required and replaced; deployModels and readModels are optional and, when omitted, keep the member's current value (they are not reset to false).",
  });

/** Body of the two PUT .../permissions operations (atomic replace). */
export const PermissionsUpdateRequestSchema = z
  .object({ permissions: InvoicePermissionsUpdateSchema })
  .strict()
  .meta({ id: "PermissionsUpdateRequest" });

/** Distinct user ids of a bulk operation (at most 200). */
const BulkUserIdsSchema = z
  .array(z.uuid())
  .min(1)
  .max(200)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "userIds must be unique",
  });

/** Body of the two bulk PUT .../memberships/permissions operations. */
export const BulkPermissionsUpdateRequestSchema = z
  .object({
    userIds: BulkUserIdsSchema,
    permissions: InvoicePermissionsUpdateSchema,
  })
  .strict()
  .meta({
    id: "BulkPermissionsUpdateRequest",
    description:
      "Replaces the permissions of every listed member, all or nothing. An omitted deployModels or readModels keeps each member's current value.",
  });
