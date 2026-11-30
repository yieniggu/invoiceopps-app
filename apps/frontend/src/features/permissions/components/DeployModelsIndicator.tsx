import { Boxes, Eye } from "lucide-react";

import { permissionRatio, type InvoicePermissions } from "../types";

/** «Ve modelos»: the READ flag as an icon with an accessible name. */
export function ReadModelsIndicator({
  permissions,
}: {
  permissions: Pick<InvoicePermissions, "readModels">;
}) {
  if (!permissions.readModels) return null;
  return (
    <span
      className="status-icon"
      role="img"
      aria-label="Ve modelos"
      title="Ve modelos"
    >
      <Eye aria-hidden="true" focusable="false" size={16} />
    </span>
  );
}

/**
 * «Ve modelos» and «Escribe y despliega modelos» as icons with accessible names, shown
 * next to a permission summary when each flag is on. The invoice ratio
 * ("2 de 4") covers the four invoice flags only, so without these the models
 * flags would be invisible in every summary.
 */
export function DeployModelsIndicator({
  permissions,
}: {
  permissions: Pick<InvoicePermissions, "deployModels" | "readModels">;
}) {
  return (
    <>
      <ReadModelsIndicator permissions={permissions} />
      {permissions.deployModels ? (
        <span
          className="status-icon"
          role="img"
          aria-label="Escribe y despliega modelos"
          title="Escribe y despliega modelos"
        >
          <Boxes aria-hidden="true" focusable="false" size={16} />
        </span>
      ) : null}
    </>
  );
}

/** "2 de 4 permisos" plus the models indicators when they apply. */
export function PermissionRatio({
  permissions,
}: {
  permissions: InvoicePermissions;
}) {
  return (
    <>
      {permissionRatio(permissions)} permisos
      <DeployModelsIndicator permissions={permissions} />
    </>
  );
}
