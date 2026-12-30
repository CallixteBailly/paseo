/**
 * The route a command of the quick view of the floating Slime hands to a main window. One rule
 * for both sides: the main process refuses anything else before it touches a window, and the
 * listener of the app refuses it before it navigates. A route that slipped through would hurt
 * twice: a protocol-relative one (`//host`) or a backslashed one sends a development window to
 * another origin (`new URL("//host", devServer)`), and a route the window cannot resolve leaves
 * a window that never loads.
 */

/** The longest route the quick view may hand over, so a window always resolves it. */
export const SLIME_OPEN_ROUTE_MAX_LENGTH = 2048;

/**
 * The route of the app a quick view command opens, or null for anything else: exactly one
 * leading slash, no backslash, no control character (C0 and C1), no whitespace, no percent that
 * does not open a valid escape, at most `SLIME_OPEN_ROUTE_MAX_LENGTH` characters. The root route
 * alone is one too: it opens a window on its own startup route. Routes the builders produce
 * satisfy all of it.
 */
export function slimeOpenRouteOf(input: unknown): string | null {
  if (typeof input !== "string") {
    return null;
  }
  if (input.length > SLIME_OPEN_ROUTE_MAX_LENGTH) {
    return null;
  }
  if (!input.startsWith("/") || input.startsWith("//")) {
    return null;
  }
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index] ?? "";
    if (character === "\\") {
      return null;
    }
    const code = character.codePointAt(0) ?? 0;
    // Control characters (which cover tab, newline and carriage return, and the C1 range) and
    // any other whitespace never appear in a route the builders produce.
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return null;
    }
    if (/\s/u.test(character)) {
      return null;
    }
    // A percent that does not open a valid escape cannot be resolved by the window that takes
    // the route: the app scheme refuses it and the window would never load.
    if (character === "%" && !/^[0-9a-fA-F]{2}$/.test(input.slice(index + 1, index + 3))) {
      return null;
    }
  }
  return input;
}
