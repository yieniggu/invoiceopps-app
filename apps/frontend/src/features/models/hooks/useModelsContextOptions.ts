import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";

import { useIdentityId } from "../../auth/hooks/useSession";
import { orgGroupsKey } from "../../auth/session/queryKeys";
import type { Profile } from "../../auth/types";
import { listGroups } from "../../groups/api/groupsApi";
import type { Group } from "../../groups/types";
import type { OrganizationGroups } from "../../invoices/invoiceScopes";
import { modelsContextOptions } from "../modelsContexts";

// Same cache entry and freshness as the token and invoice scope selectors.
const GROUPS_STALE_TIME_MS = 60_000;

// Module-level so useQueries keeps its result referentially stable.
const keepGroups = (results: Array<{ data: Group[] | undefined }>) =>
  results.map(({ data }) => data);

/**
 * Contexts the Models selector offers. The profile only lists the groups a
 * person belongs to, so the groups the API lists are added for the
 * organizations with the Models section on where the person has
 * organization-level read (`readModels` or `deployModels`): that flag cascades
 * to every group. While that list loads, or if it fails, the profile's own
 * contexts stay.
 */
export function useModelsContextOptions(profile: Profile) {
  const identityId = useIdentityId();
  const organizationIds = useMemo(
    () =>
      profile.memberships
        .filter(
          ({ organization, permissions }) =>
            organization.mlEnabled === true &&
            (permissions.readModels === true ||
              permissions.deployModels === true),
        )
        .map(({ organization }) => organization.id),
    [profile],
  );
  const groups = useQueries({
    queries: organizationIds.map((organizationId) => ({
      queryKey: orgGroupsKey(identityId, organizationId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        listGroups(organizationId, signal),
      staleTime: GROUPS_STALE_TIME_MS,
    })),
    combine: keepGroups,
  });
  const organizationGroups = useMemo<OrganizationGroups>(
    () =>
      new Map(
        organizationIds.flatMap((organizationId, index) => {
          const listed = groups[index];
          return listed ? [[organizationId, listed] as const] : [];
        }),
      ),
    [organizationIds, groups],
  );
  return useMemo(
    () => modelsContextOptions(profile, organizationGroups),
    [profile, organizationGroups],
  );
}
