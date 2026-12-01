import { BackLink } from "../../../components/BackLink";
import { CopyableId } from "../../../components/CopyableId";
import { LinkButton } from "../../../components/LinkButton";
import { PageHeader } from "../../../components/PageHeader";
import { QueryFeedback } from "../../../components/QueryFeedback";
import type { Profile } from "../../auth/types";
import { paths } from "../../navigation/paths";
import { Toast } from "../../../components/Toast";
import { useRouteNotice } from "../../navigation/useRouteNotice";
import {
  YourPermissions,
  type Viewer,
} from "../../permissions/components/YourPermissions";
import type { InvoicePermissions } from "../../permissions/types";
import { ModelsSectionToggle } from "../components/ModelsSectionToggle";
import { OrganizationGate } from "../components/OrganizationGate";
import { useOrganizationQuery } from "../hooks/useOrganizations";

/** Summary of one organization of mine, with the way into its people and groups. */
export function OrganizationDetailScreen({ profile }: { profile: Profile }) {
  return (
    <OrganizationGate profile={profile}>
      {({ organization, canManage }) => {
        const membership = profile.memberships.find(
          (entry) => entry.organization.id === organization.id,
        );
        return (
          <OrganizationSummaryView
            key={organization.id}
            organization={organization}
            canManage={canManage}
            permissions={membership?.permissions}
            viewer={
              membership?.role === "ADMIN"
                ? "admin"
                : !membership && profile.isPlatformAdministrator
                  ? "platform"
                  : "member"
            }
          />
        );
      }}
    </OrganizationGate>
  );
}

function OrganizationSummaryView({
  organization,
  canManage,
  permissions,
  viewer,
}: {
  organization: { id: string; name: string };
  canManage: boolean;
  /** My organization-level flags (they apply to the organization scope only). */
  permissions: InvoicePermissions | undefined;
  viewer: Viewer;
}) {
  const query = useOrganizationQuery(organization.id);
  const detail = query.data;
  const notice = useRouteNotice();

  return (
    <div className="screen-stack">
      <BackLink to={paths.organizations}>Organizaciones</BackLink>
      <PageHeader
        eyebrow="Organización"
        title={organization.name}
        description={
          canManage
            ? "Eres administrador: gestiona aquí a las personas y los grupos de esta organización."
            : "Eres miembro de esta organización. Aquí ves su información y tus grupos."
        }
        action={
          <div className="header-actions">
            {/* Every member may see who else belongs (the reduced list). */}
            <LinkButton
              to={paths.organizationMembers(organization.id)}
              variant={canManage ? "primary" : "secondary"}
            >
              Miembros
            </LinkButton>
            <LinkButton
              to={paths.organizationGroups(organization.id)}
              variant={canManage ? "secondary" : "primary"}
            >
              Grupos
            </LinkButton>
            {canManage ? (
              <>
                <LinkButton
                  to={paths.newOrganizationMember(organization.id)}
                  variant="secondary"
                >
                  Agregar miembro
                </LinkButton>
                <LinkButton
                  to={paths.editOrganization(organization.id)}
                  variant="secondary"
                >
                  Editar organización
                </LinkButton>
              </>
            ) : null}
          </div>
        }
      />
      <Toast message={notice.message} noticeId={notice.id} />
      <QueryFeedback
        query={query}
        skeleton={3}
        loadingLabel="Cargando organización"
        error="No fue posible cargar la información de la organización."
        staleError="No fue posible actualizar la información de la organización; lo que ves puede estar desactualizado."
        retryLabel="Reintentar organización"
      />
      {detail ? (
        <section aria-labelledby="organization-summary-title">
          <h2 id="organization-summary-title">Resumen</h2>
          <dl className="summary-list">
            <div>
              <dt>Nombre</dt>
              <dd>{detail.organization.name}</dd>
            </div>
            <div>
              <dt>Identificador</dt>
              <dd className="slug">{detail.organization.slug}</dd>
            </div>
            <div>
              <dt>ID de la organización</dt>
              <dd>
                <CopyableId
                  value={detail.organization.id}
                  label="ID de la organización"
                />
              </dd>
            </div>
            <div>
              <dt>Descripción</dt>
              <dd>{detail.organization.description ?? "Sin descripción"}</dd>
            </div>
            <div>
              <dt>Miembros</dt>
              <dd>{detail.summary.memberCount}</dd>
            </div>
            <div>
              <dt>{canManage ? "Grupos" : "Mis grupos"}</dt>
              <dd>{detail.summary.groupCount}</dd>
            </div>
          </dl>
        </section>
      ) : null}
      <YourPermissions
        scope="organization"
        permissions={permissions}
        viewer={viewer}
      />
      {canManage && detail ? (
        <ModelsSectionToggle
          organizationId={organization.id}
          enabled={detail.organization.mlEnabled === true}
        />
      ) : null}
    </div>
  );
}
