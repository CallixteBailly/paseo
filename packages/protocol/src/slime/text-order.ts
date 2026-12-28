/**
 * The order of the characters, not of a locale: the same on every machine, whatever the
 * language of the system. Two texts are compared code unit by code unit.
 */
export function compareText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
