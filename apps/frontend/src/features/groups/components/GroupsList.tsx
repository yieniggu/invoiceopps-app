import { Skeleton } from "../../../components/Skeleton";
import { useGroupsQuery } from "../hooks/useGroups";
import type { GroupMembershipProfile } from "../../auth/types";
import { GroupRow } from "./GroupRow";

/**
 * Groups of one organization as the API lists them: all for an ADMIN (read
 * only where it is not a member), only own groups for a USER whatever its
 * organization flags.
 */
export function GroupsList({
  organizationId,
  isAdmin,
  memberGroups = [],
}: {
  organizationId: string;
  isAdmin: boolean;
  /** My own group memberships here, for the effective-permission summary. */
  memberGroups?: GroupMembershipProfile[];
}) {
  const groups = useGroupsQuery(organizationId);
  return (
    <>
      {groups.isError ? (
        <>
          <p role="alert">
            {groups.data
              ? "No fue posible actualizar la lista de grupos. Tus cambios ya se guardaron; no repitas la operación."
              : "No fue posible cargar los grupos."}
          </p>
          <button type="button" onClick={() => void groups.refetch()}>
            Reintentar grupos
          </button>
        </>
      ) : null}
      {!groups.data ? (
        groups.isPending ? (
          <Skeleton rows={3} label="Cargando grupos" />
        ) : null
      ) : groups.data.length === 0 ? (
        <p>
          {isAdmin
            ? "Esta organización aún no tiene grupos. Crea el primero con «Crear grupo»."
            : "No perteneces a ningún grupo de esta organización todavía."}
        </p>
      ) : (
        <ul className="card-grid">
          {groups.data.map((group) => {
            const effective = memberGroups.find(
              (entry) => entry.group.id === group.id,
            )?.effective;
            return (
              <GroupRow
                key={group.id}
                organizationId={organizationId}
                group={group}
                effective={effective}
                readOnly={isAdmin && effective === undefined}
              />
            );
          })}
        </ul>
      )}
    </>
  );
}
