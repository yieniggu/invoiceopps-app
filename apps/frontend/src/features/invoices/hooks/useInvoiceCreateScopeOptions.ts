import { useMemo } from "react";

import type { Profile } from "../../auth/types";
import { createScopeOptions } from "../invoiceCreateScopes";

/**
 * Scopes the form offers: all of them come from the profile, since a group is
 * reachable only through the person's own membership of it (organization
 * create never reaches a group).
 */
export function useInvoiceCreateScopeOptions(profile: Profile) {
  return useMemo(() => createScopeOptions(profile), [profile]);
}
