import { useLocalSearchParams } from "expo-router";
import { type ReactElement } from "react";
import { View } from "react-native";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { ProjectPageScreen } from "@/screens/projects/project-page-screen";

/**
 * The route of the page of a project: its server and its project id come from the path.
 */

function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) {
    return (value[0] ?? "").trim();
  }
  return typeof value === "string" ? value.trim() : "";
}

export default function ProjectPageRoute(): ReactElement {
  const params = useLocalSearchParams<{
    serverId?: string | string[];
    projectId?: string | string[];
  }>();
  const serverId = firstParam(params.serverId);
  const projectId = firstParam(params.projectId);

  if (serverId === "" || projectId === "") {
    return <View testID="project-page-empty" />;
  }
  return (
    <HostRouteBootstrapBoundary>
      <ProjectPageScreen serverId={serverId} projectId={projectId} />
    </HostRouteBootstrapBoundary>
  );
}
