import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ProjectOverviewGetResponsePayload } from "@getpaseo/protocol/projects/rpc-schemas";

/** The key of the overview of the projects: under `projects`, so that an add or a removal
 * invalidates it with its family. */
export function projectsOverviewQueryKey(serverId: string): readonly unknown[] {
  return ["projects", "overview", serverId];
}

/** What the read of the overview needs from a client: the raw method, nothing else. */
export type ProjectsOverviewClient = Pick<DaemonClient, "getProjectOverview">;

/**
 * Reads the overview and keeps the payload whole.
 *
 * Every reader of the overview goes through this key and this read: React Query hands one entry
 * of its cache to every reader of a key, so a reader that stored another shape under the same key
 * would hand its data to the others. The request goes through the raw method of the DaemonClient,
 * since the `client.projects.*` wrapper sits on `createPaseoClient`, which the app does not hold.
 * The sentence of the daemon is English: a reader says the failure in its own words.
 */
export async function readProjectsOverview(
  client: ProjectsOverviewClient,
): Promise<ProjectOverviewGetResponsePayload> {
  const payload = await client.getProjectOverview();
  if (payload.error !== null) {
    throw new Error("projects.overview refused");
  }
  return payload;
}
