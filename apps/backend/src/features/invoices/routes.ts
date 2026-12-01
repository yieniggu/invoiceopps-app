import type { Operation } from "../../http/registry.js";
import {
  bearerForbiddenResponse,
  bearerUnauthenticatedResponse,
  errorResponse,
  notFoundResponse,
  retryableConflictResponse,
  retryableReadConflictResponse,
  validationResponse,
} from "../../http/standard-responses.js";
import type { AuthService } from "../auth/services.js";
import type { ApiTokenAuthenticator } from "../api-tokens/bearer.js";
import { createInvoiceController } from "./controllers.js";
import {
  IdempotencyKeyHeaderSchema,
  INVOICE_CREATE_EXAMPLES,
  InvoiceCreateRequestSchema,
  InvoiceTargetQuerySchema,
  InvoiceListQuerySchema,
  InvoicePageSchema,
  InvoiceParamsSchema,
  InvoiceResponseSchema,
  InvoiceViewResponseSchema,
} from "./schemas.js";
import type {
  InvoiceCreateService,
  InvoiceDeleteService,
  InvoiceReadService,
} from "./services.js";

const TAG = "Invoices";

export function createInvoiceOperations(
  auth: AuthService | undefined,
  invoices: InvoiceCreateService | undefined,
  reads: InvoiceReadService | undefined,
  deletion: InvoiceDeleteService | undefined,
  tokens?: ApiTokenAuthenticator,
): Operation[] {
  const controller = createInvoiceController(
    auth,
    invoices,
    reads,
    deletion,
    tokens,
  );

  return [
    {
      method: "get",
      path: "/invoices",
      summary:
        "List the invoices of an organization, of one group or of no group, newest first (without groupId and without ungrouped: every invoice for an organization ADMIN or the platform administrator, otherwise only the scopes the actor may read)",
      tag: TAG,
      secured: true,
      bearer: true,
      query: InvoiceListQuerySchema,
      responses: {
        200: {
          description:
            "One page of invoices, each with groupName (null in the organization scope); total counts every invoice matching the same filters",
          schema: InvoicePageSchema,
        },
        400: validationResponse(
          "unknown or repeated query parameter, malformed organizationId or groupId, groupId together with ungrouped=true, unknown businessStatus, impossible or inverted issued dates, q over 120 characters, page outside 1..10000 or pageSize outside 1..100",
        ),
        401: bearerUnauthenticatedResponse,
        403: bearerForbiddenResponse(
          "a session actor that is neither the platform administrator nor an organization ADMIN lacks readInvoices in this scope (organization flags for ungrouped invoices; the group membership flags in a group; without groupId and ungrouped, no scope at all is readable), or the organization is disabled. The platform administrator and organization ADMINs read every invoice of the organization read-only, but never through an API token (a token is evaluated by its scopes and the owner's real permissions)",
        ),
        404: notFoundResponse(
          "the organization does not exist, the actor is neither a member nor the platform administrator, the group does not belong to the organization, or the actor is neither an ADMIN (read through a session) nor a member of the group: organization flags never reach a group",
        ),
        503: retryableReadConflictResponse,
      },
      handler: controller.list,
    },
    {
      method: "get",
      path: "/invoices/{invoiceId}",
      summary: "Get one invoice by id within its organization context",
      tag: TAG,
      secured: true,
      bearer: true,
      params: InvoiceParamsSchema,
      query: InvoiceTargetQuerySchema,
      responses: {
        200: {
          description:
            "The invoice with groupName (null in the organization scope), plus its automatic predictions while the organization's Models section (mlEnabled) is on. groupId is optional context: when given it must be the group of the invoice",
          schema: InvoiceViewResponseSchema,
        },
        400: validationResponse(
          "missing or malformed organizationId, malformed groupId, or an unknown query parameter",
        ),
        401: bearerUnauthenticatedResponse,
        403: bearerForbiddenResponse(
          "a session actor that is neither the platform administrator nor an organization ADMIN lacks readInvoices in the invoice scope, or the organization is disabled",
        ),
        404: notFoundResponse(
          "the organization does not exist, the actor is neither a member nor the platform administrator, the invoiceId is not a uuid, the invoice does not exist, is deleted or belongs to another organization, groupId does not match the invoice, or the actor is not an ADMIN and cannot see the group; all answer the same body",
        ),
        503: retryableReadConflictResponse,
      },
      handler: controller.get,
    },
    {
      method: "delete",
      path: "/invoices/{invoiceId}",
      summary:
        "Logically delete an invoice by id within its organization context, idempotently",
      tag: TAG,
      secured: true,
      bearer: true,
      params: InvoiceParamsSchema,
      query: InvoiceTargetQuerySchema,
      responses: {
        204: {
          description:
            "Invoice deleted (deletedAt and deletedByUserId set, one INVOICE_DELETED event recorded), or already deleted by an earlier request: repeating an authorized request changes nothing. The invoice, its creator, idempotency records and businessId are kept; the businessId stays reserved",
        },
        400: validationResponse(
          "missing or malformed organizationId, malformed groupId, or an unknown query parameter",
        ),
        401: bearerUnauthenticatedResponse,
        403: bearerForbiddenResponse(
          "the invoice is in the actor's scope but the actor lacks the applicable delete flag: deleteOwnInvoices for an invoice the actor created, deleteOthersInvoices otherwise (organization flags for an organization invoice; the group membership flags for a group invoice); readInvoices and createInvoices are not required; an organization ADMIN that is not a member of the invoice's group sees it read-only and gets 403; or the organization is disabled",
        ),
        404: notFoundResponse(
          "the organization does not exist or the actor is not a member (the platform administrator has no implicit membership), the invoiceId is not a uuid, the invoice does not exist or belongs to another organization, groupId does not match the invoice, or the invoice belongs to a group the actor is not in (and the actor is not an ADMIN using a session), whatever the organization flags; all answer the same body",
        ),
        503: retryableConflictResponse,
      },
      handler: controller.remove,
    },
    {
      method: "post",
      path: "/invoices",
      summary:
        "Create an invoice in an organization or in one of its groups, idempotently",
      tag: TAG,
      secured: true,
      bearer: true,
      headers: IdempotencyKeyHeaderSchema,
      requestBody: InvoiceCreateRequestSchema,
      requestExamples: INVOICE_CREATE_EXAMPLES,
      responses: {
        201: {
          description:
            "Invoice created (processingStatus NOT_REQUESTED), or the stored response of an earlier identical request with the same Idempotency-Key (Idempotency-Replayed: true)",
          schema: InvoiceResponseSchema,
          headers: {
            Location: {
              description:
                "Context-bearing URL of the invoice: /api/v1/invoices/{id}?organizationId=...[&groupId=...]",
            },
            "Idempotency-Replayed": {
              description: "true only when the response is a replay",
            },
          },
        },
        400: validationResponse(
          "missing or malformed Idempotency-Key (16 to 128 of A-Z a-z 0-9 _ -), or an invalid or unknown body field; nothing is persisted",
        ),
        401: bearerUnauthenticatedResponse,
        403: bearerForbiddenResponse(
          "the actor lacks createInvoices in this scope (organization flags, or the group membership flags in a group), an organization ADMIN using a session targets a group it is not a member of, or the organization is disabled; checked before any stored response is read",
        ),
        404: notFoundResponse(
          "the organization does not exist, the actor is not a member (the platform administrator has no implicit membership), the group does not belong to the organization, or the actor is not a member of the group (organization flags never reach a group)",
        ),
        409: errorResponse(
          "IDEMPOTENCY_CONFLICT: the key was already used in this scope with a different body; BUSINESS_ID_CONFLICT: the businessId already exists in the organization (soft-deleted invoices keep theirs reserved)",
        ),
        410: errorResponse(
          "INVOICE_DELETED: the invoice created with this key was deleted; it is not restored or recreated",
        ),
        503: retryableConflictResponse,
      },
      handler: controller.create,
    },
  ];
}
