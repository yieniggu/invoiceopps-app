import { z } from "zod";

import { OrganizationRole } from "../../generated/prisma/client.js";
import { InvoicePermissionsSchema } from "../groups/permissions-schema.js";
import { hasNoNul, NO_NUL } from "../../text.js";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "./password-policy.js";

export const LoginRequestSchema = z
  .object({
    rut: z.string().meta({ examples: ["12.345.678-5"] }),
    password: z.string().max(MAX_PASSWORD_LENGTH),
  })
  .meta({ id: "LoginRequest" });

export const AuthUserSchema = z
  .object({ id: z.string(), name: z.string(), rut: z.string() })
  .meta({ id: "AuthUser" });

export const LoginResponseSchema = z
  .object({ user: AuthUserSchema })
  .meta({ id: "LoginResponse" });

export const AuthProfileSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    rut: z.string(),
    email: z.string().nullable(),
    username: z.string().nullable(),
    mustChangePassword: z.boolean(),
    isPlatformAdministrator: z.boolean(),
    memberships: z.array(
      z.object({
        organization: z.object({
          id: z.string(),
          name: z.string(),
          slug: z.string(),
          mlEnabled: z.boolean().meta({
            description:
              "Whether the Models section is turned on for the organization (MLOPS-05).",
          }),
        }),
        role: z.enum(OrganizationRole),
        permissions: InvoicePermissionsSchema.meta({
          description: "Flags of the organization membership alone.",
        }),
        groups: z.array(
          z.object({
            group: z.object({ id: z.string(), name: z.string() }),
            permissions: InvoicePermissionsSchema.meta({
              description: "Flags of the group membership alone.",
            }),
            effective: InvoicePermissionsSchema.meta({
              description:
                "The group membership flags only, organization flags never reach a group; readModels also true when deployModels is (all false while the organization is disabled or onboarding is pending). Presentation only: the server decides.",
            }),
          }),
        ),
      }),
    ),
  })
  .meta({
    id: "AuthProfile",
    examples: [
      {
        id: "user-1",
        name: "Ada Lovelace",
        rut: "12.345.678-5",
        email: null,
        username: "ada",
        mustChangePassword: false,
        isPlatformAdministrator: false,
        memberships: [
          {
            organization: {
              id: "org-1",
              name: "Acme",
              slug: "acme",
              mlEnabled: false,
            },
            role: "USER",
            permissions: {
              readInvoices: true,
              createInvoices: false,
              deleteOwnInvoices: false,
              deleteOthersInvoices: false,
              deployModels: false,
              readModels: false,
            },
            groups: [
              {
                group: { id: "group-1", name: "Finance" },
                permissions: {
                  readInvoices: false,
                  createInvoices: true,
                  deleteOwnInvoices: false,
                  deleteOthersInvoices: false,
                  deployModels: false,
                  readModels: false,
                },
                effective: {
                  readInvoices: true,
                  createInvoices: true,
                  deleteOwnInvoices: false,
                  deleteOthersInvoices: false,
                  deployModels: false,
                  readModels: false,
                },
              },
            ],
          },
        ],
      },
    ],
  });

export const ProfileResponseSchema = z
  .object({ profile: AuthProfileSchema })
  .meta({ id: "ProfileResponse" });

export const PasswordChangeRequestSchema = z
  .object({
    currentPassword: z.string().max(MAX_PASSWORD_LENGTH),
    newPassword: z
      .string()
      .min(MIN_PASSWORD_LENGTH, {
        error: `The new password must have at least ${MIN_PASSWORD_LENGTH} characters`,
      })
      .max(MAX_PASSWORD_LENGTH, {
        error: `The new password cannot exceed ${MAX_PASSWORD_LENGTH} characters`,
      }),
  })
  .strict()
  .meta({ id: "PasswordChangeRequest" });

export const MAX_EMAIL_LENGTH = 254;
export const MAX_USERNAME_LENGTH = 64;

// Trimmed; a blank value (or null) clears the field, like a blank description.
const emailAddress = z.email();
const profileEmail = z
  .string()
  .trim()
  .max(MAX_EMAIL_LENGTH)
  .refine(hasNoNul, NO_NUL)
  .refine((value) => value === "" || emailAddress.safeParse(value).success, {
    message: "Must be a valid email address",
  })
  // Compared case-insensitively by storing it in lower case.
  .transform((value) => (value === "" ? null : value.toLowerCase()))
  .nullable()
  .optional()
  .meta({
    description: `Email address, trimmed and stored in lower case, at most ${MAX_EMAIL_LENGTH} characters and unique among users; blank or null clears it`,
  });
const profileUsername = z
  .string()
  .trim()
  .max(MAX_USERNAME_LENGTH)
  .refine(hasNoNul, NO_NUL)
  .transform((value) => value || null)
  .nullable()
  .optional()
  .meta({
    description: `Username, trimmed, at most ${MAX_USERNAME_LENGTH} characters and unique among users; blank or null clears it`,
  });

export const ProfileUpdateSchema = z
  .object({ email: profileEmail, username: profileUsername })
  .strict()
  .refine((update) => Object.keys(update).length > 0, {
    message: "At least one field is required",
    // Unknown keys already produced an issue; do not add a second one.
    when: (payload) => payload.issues.length === 0,
  })
  .meta({ id: "ProfileUpdateRequest" });
