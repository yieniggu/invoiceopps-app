import { isUuid } from "../../lib/uuid";
import type { Profile } from "../auth/types";
import type { OrganizationGroups } from "../invoices/invoiceScopes";
import type { InvoicePermissions } from "../permissions/types";
import type { ModelsContext } from "./types";

export interface ModelsContextOption extends ModelsContext {
  /** Stable, unique `<option value>`. */
  value: string;
  /** «Organización · Acme» or «Grupo Compras · Acme». */
  label: string;
  /** May write here (effective `deployModels`): presentation only, the API decides. */
  canDeploy: boolean;
}

/** Effective read of models: `readModels`, which `deployModels` implies. */
const canRead = (
  flags: Pick<InvoicePermissions, "readModels" | "deployModels">,
) => flags.readModels === true || flags.deployModels === true;

/**
 * Contexts the Models section can act in: for every organization with
 * `mlEnabled` on, the organization itself when the person has the read flag
 * there, and each group the person belongs to whose effective flags grant
 * read (organization OR group). With organization-level read the other groups
 * of the organization (`organizationGroups`, which the profile does not list
 * because the person is not a member) are offered too, with the organization's
 * write flag: the organization flags cascade to every group. The server stays
 * the authority and answers 403/404 to anything else.
 */
export function modelsContextOptions(
  { memberships }: Pick<Profile, "memberships">,
  organizationGroups: OrganizationGroups = new Map(),
): ModelsContextOption[] {
  return memberships
    .filter(({ organization }) => organization.mlEnabled === true)
    .flatMap(({ organization, permissions, groups }) => [
      ...(canRead(permissions)
        ? [
            {
              value: `org:${organization.id}`,
              label: `Organización · ${organization.name}`,
              organizationId: organization.id,
              groupId: null,
              canDeploy: permissions.deployModels === true,
            },
          ]
        : []),
      ...groups
        .filter(({ effective }) => canRead(effective))
        .map(({ group, effective }) => ({
          value: `group:${organization.id}:${group.id}`,
          label: `Grupo ${group.name} · ${organization.name}`,
          organizationId: organization.id,
          groupId: group.id,
          canDeploy: effective.deployModels === true,
        })),
      ...(canRead(permissions)
        ? (organizationGroups.get(organization.id) ?? [])
            .filter(({ id }) => !groups.some(({ group }) => group.id === id))
            .map((group) => ({
              value: `group:${organization.id}:${group.id}`,
              label: `Grupo ${group.name} · ${organization.name}`,
              organizationId: organization.id,
              groupId: group.id,
              canDeploy: permissions.deployModels === true,
            }))
        : []),
    ]);
}

/** The option the URL asks for, else the first one (the screen's default). */
export function selectedModelsContext(
  options: readonly ModelsContextOption[],
  params: URLSearchParams,
): ModelsContextOption | undefined {
  const organizationId = params.get("organizationId");
  const groupId = params.get("groupId");
  if (organizationId && isUuid(organizationId)) {
    const wanted = options.find(
      (option) =>
        option.organizationId === organizationId &&
        option.groupId === (groupId && isUuid(groupId) ? groupId : null),
    );
    if (wanted) return wanted;
  }
  return options[0];
}

/** «Modelos» is offered when the person can read models in any context. */
export const hasModelsAccess = (profile: Pick<Profile, "memberships">) =>
  modelsContextOptions(profile).length > 0;
