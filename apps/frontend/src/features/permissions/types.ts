/**
 * The flags a person holds at one level: four invoice flags plus the two
 * models flags (MLOPS-08). `deployModels` is the models WRITE flag (deploy,
 * toggle inference, log to MLflow) and `readModels` the READ flag. None
 * implies another in what is stored; in the *effective* flags the API sends,
 * `readModels` is also true whenever `deployModels` is.
 */
export interface InvoicePermissions {
  readInvoices: boolean;
  createInvoices: boolean;
  deleteOwnInvoices: boolean;
  deleteOthersInvoices: boolean;
  deployModels: boolean;
  readModels: boolean;
}

/** The four invoice flags: what the "n de 4" summary and "Marcar todos" cover. */
export const PERMISSION_LABELS: ReadonlyArray<
  readonly [keyof InvoicePermissions, string]
> = [
  ["readInvoices", "Leer facturas"],
  ["createInvoices", "Crear facturas"],
  ["deleteOwnInvoices", "Eliminar facturas propias"],
  ["deleteOthersInvoices", "Eliminar facturas de otros"],
];

/**
 * The two models flags: shown as their own toggles, outside the invoice
 * summary, read first.
 */
export const MODEL_PERMISSION_LABELS: ReadonlyArray<
  readonly [keyof InvoicePermissions, string]
> = [
  ["readModels", "Ver modelos"],
  ["deployModels", "Escribir y desplegar modelos"],
];

export type ModelFlag = "readModels" | "deployModels";

/**
 * What a bulk PUT carries: the four invoice flags always, and each models flag
 * only when the admin touched its toggle (the backend keeps each member's own
 * value when it is omitted, CR-590).
 */
export type BulkPermissions = Omit<InvoicePermissions, ModelFlag> &
  Partial<Pick<InvoicePermissions, ModelFlag>>;

export const NO_PERMISSIONS: InvoicePermissions = {
  readInvoices: false,
  createInvoices: false,
  deleteOwnInvoices: false,
  deleteOthersInvoices: false,
  deployModels: false,
  readModels: false,
};

/**
 * Sets the four invoice flags together and leaves the models flags as they
 * are: reading or writing models is a separate decision, never implied nor
 * undone by the «Marcar todos» / «Desmarcar todos» buttons.
 */
export const withInvoiceFlags = (
  permissions: InvoicePermissions,
  on: boolean,
): InvoicePermissions => ({
  ...permissions,
  readInvoices: on,
  createInvoices: on,
  deleteOwnInvoices: on,
  deleteOthersInvoices: on,
});

/** Number of flags set to true. */
export const countPermissions = (permissions: InvoicePermissions) =>
  PERMISSION_LABELS.filter(([flag]) => permissions[flag]).length;

/** "2 de 4": the compact permission summary of tables and folded editors. */
export const permissionRatio = (permissions: InvoicePermissions) =>
  `${countPermissions(permissions)} de ${PERMISSION_LABELS.length}`;

export const samePermissions = (
  left: InvoicePermissions,
  right: InvoicePermissions,
) =>
  [...PERMISSION_LABELS, ...MODEL_PERMISSION_LABELS].every(
    ([flag]) => left[flag] === right[flag],
  );

const joinWithY = (parts: string[]) =>
  parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}`
    : (parts[0] ?? "");

/** Human summary of the four independent invoice flags. */
export function describePermissions(permissions: InvoicePermissions) {
  const clauses: string[] = [];
  const base = [
    permissions.readInvoices ? "leer" : "",
    permissions.createInvoices ? "crear" : "",
  ].filter(Boolean);
  if (base.length > 0) clauses.push(`${joinWithY(base)} facturas`);
  if (permissions.deleteOwnInvoices && permissions.deleteOthersInvoices)
    clauses.push("eliminar facturas propias y de otras personas");
  else if (permissions.deleteOwnInvoices)
    clauses.push("eliminar sus propias facturas");
  else if (permissions.deleteOthersInvoices)
    clauses.push("eliminar facturas de otras personas");
  return clauses.length === 0
    ? "Sin permisos sobre facturas"
    : `Puede ${joinWithY(clauses)}`;
}
