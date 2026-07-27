import { requireProjectPermission, requireUser, type ProjectContext } from "./authz";
import type { Permission } from "./rbac";
import { listOrganizationsForUser, listProjects, resolveProjectAccess } from "./tenancy";
import { DomainError } from "./types";

/**
 * Resolving "which project?" when a caller has not said.
 *
 * Hookwell 1.0 had no projects, so its API calls carry no project id. Rather than
 * break every existing script and API consumer at the 2.0 upgrade, an omitted
 * project falls back to the caller's only project — which is exactly the
 * situation a self-hosted single-team install is in.
 *
 * The fallback deliberately refuses to guess once there is more than one project:
 * silently picking the first would eventually write someone's endpoint into the
 * wrong tenant, which is far worse than an explicit error.
 */

/** The caller's sole project, or null when the answer is ambiguous. */
export function soleProjectFor(userId: string): string | null {
  const projects = listOrganizationsForUser(userId).flatMap((org) => listProjects(org.id));
  return projects.length === 1 ? (projects[0]?.id ?? null) : null;
}

export function listAccessibleProjects(userId: string) {
  return listOrganizationsForUser(userId).flatMap((org) =>
    listProjects(org.id).map((project) => ({ ...project, orgName: org.name, role: org.role })),
  );
}

/**
 * Resolve and authorise a project for a request.
 *
 * @param explicitProjectId the id from the query string or body, if any
 */
export async function resolveProjectContext(
  explicitProjectId: string | null | undefined,
  permission: Permission,
  request?: Request,
): Promise<ProjectContext> {
  if (explicitProjectId) {
    return requireProjectPermission(explicitProjectId, permission, request);
  }

  const { userId } = await requireUser(request);
  const sole = soleProjectFor(userId);

  if (!sole) {
    const count = listAccessibleProjects(userId).length;
    throw new DomainError(
      count === 0 ? "no_project" : "project_required",
      400,
      count === 0
        ? "Create a project before adding endpoints."
        : "You belong to more than one project — say which one with ?projectId=…",
    );
  }

  return requireProjectPermission(sole, permission, request);
}

/** Assert the caller may act on an endpoint, via the project that owns it. */
export async function requireEndpointAccess(
  endpointProjectId: string,
  permission: Permission,
  request?: Request,
): Promise<ProjectContext> {
  return requireProjectPermission(endpointProjectId, permission, request);
}

export function assertProjectVisible(projectId: string, userId: string): void {
  if (!resolveProjectAccess(projectId, userId)) {
    throw new DomainError("project_not_found", 404);
  }
}
