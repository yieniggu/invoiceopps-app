import type { Profile } from "../auth/types";
import { invoiceScopeValue } from "./invoiceScopes";

// Where a person may create an invoice. As with the inbox, the profile only
// decides what the form offers; the API stays the authority (403/404).

type Memberships = Pick<Profile, "memberships">;

export interface CreateScopeOption {
  /** Stable, unique `<option value>` (same format as the inbox scopes). */
  value: string;
  /** Text of the `<option>`; its organization is the group's label. */
  label: string;
  organizationId: string;
  organizationName: string;
  /** `null` is the organization scope: the request then omits `groupId`. */
  groupId: string | null;
  /** The person can also read invoices there, so «Ver factura» can open it. */
  canRead: boolean;
}

export const ORGANIZATION_SCOPE_LABEL = "Sin grupo asignado";

/**
 * Scopes with effective create, in profile order: per organization the
 * organization scope (organization create) and then the groups the person
 * belongs to whose own flags grant create. Organization create never reaches
 * a group. `canRead` also holds for an organization ADMIN, who reads every
 * invoice of its organization.
 */
export function createScopeOptions({
  memberships,
}: Memberships): CreateScopeOption[] {
  return memberships.flatMap(({ organization, role, permissions, groups }) => {
    const { id: organizationId, name: organizationName } = organization;
    const administrator = role === "ADMIN";
    const options: CreateScopeOption[] = [];
    if (permissions.createInvoices)
      options.push({
        value: invoiceScopeValue({ kind: "organization", organizationId }),
        label: ORGANIZATION_SCOPE_LABEL,
        organizationId,
        organizationName,
        groupId: null,
        canRead: administrator || permissions.readInvoices,
      });
    for (const { group, effective } of groups)
      if (effective.createInvoices)
        options.push({
          value: invoiceScopeValue({
            kind: "group",
            organizationId,
            groupId: group.id,
          }),
          label: group.name,
          organizationId,
          organizationName,
          groupId: group.id,
          canRead: administrator || effective.readInvoices,
        });
    return options;
  });
}

/** Create flag at organization level or effective through any group. */
export function hasCreateAccess({ memberships }: Memberships): boolean {
  return memberships.some(
    ({ permissions, groups }) =>
      permissions.createInvoices ||
      groups.some(({ effective }) => effective.createInvoices),
  );
}
