import { useLocalSearchParams } from "expo-router";
import { SlimeWidget } from "@/slime/SlimeWidget";

/**
 * The surface of the desktop floating window: the Slime alone, dragged by its body. The main
 * window never opens this route for itself; its Slime is the overlay the root layout mounts.
 */
export default function SlimeRoute() {
  const params = useLocalSearchParams<{ surface?: string }>();
  if (params.surface !== "slime") {
    return null;
  }
  return <SlimeWidget surface />;
}
