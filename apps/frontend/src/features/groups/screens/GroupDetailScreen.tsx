import { BackLink } from "../../../components/BackLink";
import { CopyableId } from "../../../components/CopyableId";
import { LinkButton } from "../../../components/LinkButton";
import { PageHeader } from "../../../components/PageHeader";
import { QueryFeedback } from "../../../components/QueryFeedback";
import type { Profile } from "../../auth/types";
import { paths } from "../../navigation/paths";
import {
  YourPermissions,
  type Viewer,
} from "../../permissions/components/YourPermissions";
import { GroupGate, type GroupContext } from "../components/GroupGate";
import { useGroupMembersPageQuery } from "../hooks/useGroups";

/** Summary of one group: its data, its member count and the way to its people. */
export function GroupDetailScreen({ profile }: { profile: Profile }) {
  return (
    <GroupGate profile={profile}>
      {(context) => {
        const membership = profile.memberships.find(
          (entry) => entry.organization.id === context.organization.id,
        );
        const viewer: Viewer =
          membership?.role === "ADMIN"
            ? "admin"
            : // Same rule as the organization page: the platform note only
              // for a platform administrator without a membership here.
              !membership && profile.isPlatformAdministrator
              ? "platform"
              : "member";
        return <GroupSummary {...context} viewer={viewer} />;
      }}
    </GroupGate>
  );
}

function GroupSummary({
  organization,
  group,
  canManage,
  effective,
  refreshFailed,
  retry,
  viewer,
}: GroupContext & { viewer: Viewer }) {
  // The member list is admin-only; a plain member sees their own flags
  // instead. One row is enough: the summary only shows how many there are.
  const members = useGroupMembersPageQuery(
    organization.id,
    group.id,
    { page: 1, pageSize: 1 },
    canManage,
  );

  return (
    <div className="screen-stack">
      <BackLink to={paths.organizationGroups(organization.id)}>
        Grupos de {organization.name}
      </BackLink>
      <PageHeader
        eyebrow={organization.name}
        title={group.name}
        description={
          canManage
            ? "Resumen del grupo. Desde «Miembros» defines quiénes lo integran y qué pueden hacer con las facturas en él."
            : effective !== undefined
              ? "El grupo y lo que puedes hacer en él por pertenecer a él."
              : "Resumen del grupo."
        }
        action={
          canManage ? (
            <div className="header-actions">
              <LinkButton to={paths.groupMembers(organization.id, group.id)}>
                Miembros
              </LinkButton>
            </div>
          ) : undefined
        }
      />
      {refreshFailed ? (
        <>
          <p role="alert">
            No fue posible actualizar la lista de grupos. Tus cambios ya se
            guardaron; no repitas la operación.
          </p>
          <button type="button" onClick={retry}>
            Reintentar grupos
          </button>
        </>
      ) : null}
      <section aria-labelledby="group-summary-title">
        <h2 id="group-summary-title">Resumen</h2>
        <dl className="summary-list">
          <div>
            <dt>Nombre</dt>
            <dd>{group.name}</dd>
          </div>
          <div>
            <dt>Descripción</dt>
            <dd>{group.description ?? "Sin descripción"}</dd>
          </div>
          <div>
            <dt>ID del grupo</dt>
            <dd>
              <CopyableId value={group.id} label="ID del grupo" />
            </dd>
          </div>
          {canManage && members.data ? (
            <div>
              <dt>Miembros</dt>
              <dd>{members.data.total}</dd>
            </div>
          ) : null}
        </dl>
        {canManage ? (
          <QueryFeedback
            query={members}
            skeleton={3}
            loadingLabel="Cargando miembros del grupo"
            error="No fue posible cargar los miembros del grupo."
            staleError="No fue posible actualizar los miembros del grupo."
            retryLabel="Reintentar miembros del grupo"
          />
        ) : null}
      </section>
      <YourPermissions
        scope="group"
        permissions={effective}
        viewer={viewer}
        member={effective !== undefined}
      />
    </div>
  );
}
