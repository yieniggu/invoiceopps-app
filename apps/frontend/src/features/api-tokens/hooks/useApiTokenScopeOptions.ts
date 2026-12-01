import { useMemo } from "react";

import type { Profile } from "../../auth/types";
import { tokenScopeOptions } from "../apiTokenScopes";

/**
 * Scopes the form offers: all of them come from the profile, since a group is
 * reachable only through the person's own membership of it (organization
 * flags never reach a group).
 */
export function useApiTokenScopeOptions(profile: Profile) {
  const options = useMemo(() => tokenScopeOptions(profile), [profile]);
  return { options };
}
