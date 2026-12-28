import { useLocalSearchParams } from "expo-router";
import { type ReactElement } from "react";
import { View } from "react-native";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { RoutinePageScreen } from "@/screens/routines/routine-page-screen";

/**
 * The route of the page of a routine: the schedule id comes from the path, the server from the
 * query of the row that opened it.
 */

function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) {
    return (value[0] ?? "").trim();
  }
  return typeof value === "string" ? value.trim() : "";
}

export default function RoutinePageRoute(): ReactElement {
  const params = useLocalSearchParams<{
    scheduleId?: string | string[];
    serverId?: string | string[];
  }>();
  const scheduleId = firstParam(params.scheduleId);
  const serverId = firstParam(params.serverId);

  if (serverId === "" || scheduleId === "") {
    return <View testID="routine-page-empty" />;
  }
  return (
    <HostRouteBootstrapBoundary>
      <RoutinePageScreen
        serverId={serverId}
        scheduleId={scheduleId}
        key={`${serverId}:${scheduleId}`}
      />
    </HostRouteBootstrapBoundary>
  );
}
