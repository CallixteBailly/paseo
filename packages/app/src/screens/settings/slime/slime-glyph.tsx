import Svg, { Path } from "react-native-svg";

/**
 * The glyph of the Slime for the settings section list: the droplet itself, drawn in code, as the
 * registry of the app has no icon for it.
 */
export function SlimeGlyph({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M12 3.2C12 3.2 5.6 10.9 5.6 15.4C5.6 18.9 8.5 20.9 12 20.9C15.5 20.9 18.4 18.9 18.4 15.4C18.4 10.9 12 3.2 12 3.2Z"
        fill="none"
        stroke={color}
        strokeWidth={1.6}
        strokeLinejoin="round"
      />
    </Svg>
  );
}
