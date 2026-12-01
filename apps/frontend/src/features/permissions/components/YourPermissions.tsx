import { useId } from "react";

import {
  MODEL_PERMISSION_LABELS,
  NO_PERMISSIONS,
  PERMISSION_LABELS,
  type InvoicePermissions,
} from "../types";

/** Who is looking: decides the read-only note above the flags. */
export type Viewer =
  /** Organization ADMIN: reads every invoice and MLflow context of it. */
  | "admin"
  /** Platform administrator without a membership here: reads every invoice. */
  | "platform"
  | "member";

/**
 * «Tus permisos»: the six flags the person holds in one scope (organization
 * or group), each as «Sí» or «No». Organization flags apply to the
 * organization scope only and group flags to that group only, so each page
 * shows its own level. The read-only access of an ADMIN or of the platform
 * administrator is not a flag: it is stated once above the list. Presentation
 * only: the API decides.
 */
export function YourPermissions({
  scope,
  permissions,
  viewer,
  member = true,
}: {
  scope: "organization" | "group";
  /** The flags of this scope; missing when the person has none here. */
  permissions: InvoicePermissions | undefined;
  viewer: Viewer;
  /** For a group: whether the person belongs to it. */
  member?: boolean;
}) {
  const titleId = useId();
  const flags = permissions ?? NO_PERMISSIONS;
  // Write implies read: the effective read is shown, as the API applies it.
  const shown: InvoicePermissions = {
    ...flags,
    readModels: flags.readModels || flags.deployModels,
  };
  const note = readOnlyNote(scope, viewer, member);
  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId}>Tus permisos</h2>
      {note ? <p className="muted">{note}</p> : null}
      <dl className="summary-list">
        {[...PERMISSION_LABELS, ...MODEL_PERMISSION_LABELS].map(
          ([flag, label]) => (
            <div key={flag}>
              <dt>{label}</dt>
              <dd>{shown[flag] ? "Sí" : "No"}</dd>
            </div>
          ),
        )}
      </dl>
    </section>
  );
}

function readOnlyNote(
  scope: "organization" | "group",
  viewer: Viewer,
  member: boolean,
): string | undefined {
  if (viewer === "member") return undefined;
  if (scope === "group" && !member)
    return viewer === "admin"
      ? "No eres miembro de este grupo: como administrador ves sus facturas y su espacio de MLflow en solo lectura."
      : "No eres miembro de este grupo: como administrador de la plataforma ves sus facturas en solo lectura.";
  return viewer === "admin"
    ? "Como administrador ves todas las facturas y espacios de MLflow de la organización y de sus grupos. Crear, eliminar y escribir dependen de estos permisos."
    : "Como administrador de la plataforma ves todas las facturas de esta organización en solo lectura; no tienes permisos propios en ella.";
}
