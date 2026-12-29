import { createElement, type ReactNode } from "react";

const Stub = () => null;

interface SvgPresentationProps {
  fill?: string;
  stroke?: string;
  strokeWidth?: number | string;
  strokeLinecap?: "butt" | "round" | "square" | "inherit";
  strokeLinejoin?: "miter" | "round" | "bevel" | "inherit";
}

type ElementProps = SvgPresentationProps & Record<string, unknown>;

/** Draws the real DOM element of an SVG primitive, so a test reads the drawing itself. */
function element(name: string) {
  return function ElementComponent(props: ElementProps & { children?: ReactNode }) {
    const attributes: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (key === "children") continue;
      // As react-native-web does: the test id of a component becomes a data attribute. React DOM
      // reads the SVG attributes in their camel case spelling.
      if (key === "testID") {
        attributes["data-testid"] = value;
        continue;
      }
      attributes[key] = value;
    }
    return createElement(name, attributes, props.children);
  };
}

function Svg({
  width,
  height,
  viewBox,
  fill,
  stroke,
  strokeWidth,
  strokeLinecap,
  strokeLinejoin,
  children,
  style,
}: SvgPresentationProps & {
  width?: number | string;
  height?: number | string;
  viewBox?: string;
  children?: ReactNode;
  style?: Record<string, unknown>;
}) {
  return createElement(
    "svg",
    { width, height, viewBox, fill, stroke, strokeWidth, strokeLinecap, strokeLinejoin, style },
    children,
  );
}

export default Svg;
export const Circle = element("circle");
export const Defs = element("defs");
export const Ellipse = element("ellipse");
export const FeColorMatrix = element("feColorMatrix");
export const FeComposite = element("feComposite");
export const FeComponentTransfer = element("feComponentTransfer");
export const FeFlood = element("feFlood");
export const FeFuncA = element("feFuncA");
export const Filter = element("filter");
export const G = element("g");
export const Line = ({
  x1,
  y1,
  x2,
  y2,
  fill,
  stroke,
  strokeWidth,
  strokeLinecap,
  strokeLinejoin,
}: SvgPresentationProps & {
  x1?: number | string;
  y1?: number | string;
  x2?: number | string;
  y2?: number | string;
}) =>
  createElement("line", {
    x1,
    y1,
    x2,
    y2,
    fill,
    stroke,
    strokeWidth,
    strokeLinecap,
    strokeLinejoin,
  });
export const LinearGradient = Stub;
export const Path = element("path");
export const Rect = ({
  x,
  y,
  width,
  height,
  rx,
  ry,
  fill,
  stroke,
  strokeWidth,
  strokeLinecap,
  strokeLinejoin,
}: SvgPresentationProps & {
  x?: number | string;
  y?: number | string;
  width?: number | string;
  height?: number | string;
  rx?: number | string;
  ry?: number | string;
}) =>
  createElement("rect", {
    x,
    y,
    width,
    height,
    rx,
    ry,
    fill,
    stroke,
    strokeWidth,
    strokeLinecap,
    strokeLinejoin,
  });
export const Stop = Stub;
export const SvgCss = Stub;
export const SvgCssUri = Stub;
export const SvgFromXml = Stub;
export const SvgUri = Stub;
// Draws an empty graphic of the icon's size, so a test can tell an icon from the space kept for it.
export const SvgXml = ({ width, height }: { width?: number; height?: number }) =>
  createElement("svg", { width, height });
export const Use = Stub;
