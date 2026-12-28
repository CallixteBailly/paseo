import { useMemo, type ReactElement } from "react";
import { View } from "react-native";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { useLocalDaemonServerId } from "@/hooks/use-is-local-daemon";
import { useAppChromeRouteSlice } from "@/navigation/route-location";
import { resolveProjectsServerId } from "@/projects/projects-overview-model";
import { useHostRuntimeConnectionStatuses, useHosts } from "@/runtime/host-runtime";
import { ProjectsOverviewScreen } from "@/screens/projects/projects-overview-screen";
import { useLastWorkspaceServerId } from "@/stores/navigation-active-workspace-store";

/**
 * The route of the overview of the projects. It reads the server of the current route, else the
 * last server used, else the local daemon, and renders nothing while no host is known.
 */

function ProjectsOverviewBody(): ReactElement {
  const { routeServerId } = useAppChromeRouteSlice();
  const lastUsedServerId = useLastWorkspaceServerId();
  const localDaemonServerId = useLocalDaemonServerId();
  const hosts = useHosts();
  const statuses = useHostRuntimeConnectionStatuses(
    useMemo(() => hosts.map((host) => host.serverId), [hosts]),
  );
  const hostsWithStatus = useMemo(
    () =>
      hosts.map((host) => ({
        serverId: host.serverId,
        online: statuses.get(host.serverId) === "online",
      })),
    [hosts, statuses],
  );

  const serverId = useMemo(
    () =>
      resolveProjectsServerId({
        routeServerId,
        lastUsedServerId,
        localDaemonServerId,
        hosts: hostsWithStatus,
      }),
    [hostsWithStatus, lastUsedServerId, localDaemonServerId, routeServerId],
  );

  if (serverId === null) {
    return <View testID="projects-overview-empty" />;
  }
  return <ProjectsOverviewScreen serverId={serverId} />;
}

export default function ProjectsRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <ProjectsOverviewBody />
    </HostRouteBootstrapBoundary>
  );
}
