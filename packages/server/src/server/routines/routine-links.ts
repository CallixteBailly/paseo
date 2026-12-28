import { isIPv4, isIPv6 } from "node:net";
import type { RoutineLinkCheck } from "@getpaseo/protocol/routines/types";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";

/**
 * What the checks of the links of a page do, and what they never ask: a HEAD only, four at a
 * time, eight seconds each, sixty at most per task, asked again after six hours. This machine,
 * a private, loopback, link-local, multicast, unspecified or reserved address (an IPv4 mapped in
 * IPv6 included), a host without a dot and LinkedIn are never asked. A redirect is never
 * followed: the link is unread, never marked. What answers 404 or 410 is marked dead; anything
 * else that cannot be read is counted unread, never marked.
 */

/** One answer of the wire: the status of the HEAD, never a redirect followed. */
export interface RoutineLinkHead {
  status: number;
}

export interface RoutineLinkFetcher {
  /**
   * Asks HEAD without following a redirect. Rejects when the request fails or times out. The
   * signal of the service (stop) ends the ask at once.
   */
  head(url: string, timeoutMs: number, signal?: AbortSignal): Promise<RoutineLinkHead>;
}

/** The addresses the host resolves to, or an empty list when it resolves to nothing. */
export type RoutineLinkResolver = (host: string) => Promise<string[]>;

export interface RoutineLinkCheckOptions {
  fetchLinks: RoutineLinkFetcher;
  resolveHost: RoutineLinkResolver;
  now?: () => Date;
}

function isRefusedIPv4(ip: string): boolean {
  const parts = ip.split(".").map((part) => Number(part));
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  return isRefusedIPv4Range(a, b);
}

/** This machine, a private range, a link-local one, a carrier network, a documentation range, a multicast or reserved one: never asked. */
function isRefusedIPv4Range(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) {
    return true;
  }
  if (a === 169) return b === 254;
  if (a === 172) return b >= 16 && b <= 31;
  if (a === 192) return b === 0 || b === 168;
  if (a === 100) return b >= 64 && b <= 127;
  if (a === 198) return b === 18 || b === 19 || b === 51;
  if (a === 203) return b === 0;
  return false;
}

/** Expands an IPv6 address to its eight 16-bit groups in hex. */
function expandIPv6(ip: string): number[] | null {
  const halves = ip.split("::");
  if (halves.length > 2) {
    return null;
  }
  const groupsOf = (side: string): number[] =>
    side === "" ? [] : side.split(":").map((group) => Number.parseInt(group, 16) || 0);
  const leftGroups = groupsOf(halves[0] ?? "");
  const rightGroups = halves[1] === undefined ? [] : groupsOf(halves[1]);
  const missing = 8 - leftGroups.length - rightGroups.length;
  if (
    missing < 0 ||
    (halves.length === 2 && missing === 0) ||
    (halves.length === 1 && missing !== 0)
  ) {
    return null;
  }
  return [...leftGroups, ...Array<number>(missing).fill(0), ...rightGroups];
}

/** Whether the eight groups sit in the ::ffff:0:0/96 prefix of an IPv4 mapped in IPv6. */
function isIPv4Mapped(groups: number[]): boolean {
  return (
    groups.length === 8 &&
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  );
}

function isRefusedIPv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  const [left] = lower.split("%");
  if (left === undefined) {
    return true;
  }
  // An IPv4 mapped in IPv6 (::ffff:0:0/96, the dotted and the hex forms alike) is judged as the
  // IPv4 it carries.
  const groups = expandIPv6(left);
  if (groups !== null && isIPv4Mapped(groups)) {
    const group6 = groups[6] ?? 0;
    const group7 = groups[7] ?? 0;
    const carried = `${group6 >> 8}.${group6 & 0xff}.${group7 >> 8}.${group7 & 0xff}`;
    return isRefusedIPv4(carried);
  }
  // An IPv4 mapped in IPv6 is judged as the IPv4 it carries.
  const mapped = left.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) {
    return isRefusedIPv4(mapped[1] ?? "");
  }
  if (left === "::" || left === "::1") return true;
  if (left.startsWith("fc") || left.startsWith("fd")) return true;
  if (
    left.startsWith("fe8") ||
    left.startsWith("fe9") ||
    left.startsWith("fea") ||
    left.startsWith("feb")
  ) {
    return true;
  }
  if (left.startsWith("ff")) return true;
  if (left.startsWith("64:ff9b:")) return true;
  if (left.startsWith("100::")) return true;
  if (left.startsWith("2001:db8:")) return true;
  return false;
}

/** Whether an address is one the checks never ask. */
export function isRefusedAddress(address: string): boolean {
  if (isIPv4(address)) {
    return isRefusedIPv4(address);
  }
  if (isIPv6(address)) {
    return isRefusedIPv6(address);
  }
  return true;
}

/** Whether a host of a link is one the checks never ask. */
export function isRefusedHost(host: string): boolean {
  const lower = host.toLowerCase().replace(/\.$/, "");
  if (lower === "") {
    return true;
  }
  if (lower === "linkedin.com" || lower.endsWith(".linkedin.com")) {
    return true;
  }
  if (isIPv4(lower) || isIPv6(lower)) {
    return isRefusedAddress(lower);
  }
  if (!lower.includes(".")) {
    return true;
  }
  // A literal address in the brackets of a link is judged as an address.
  const bracketed = lower.match(/^\[(.+)\]$/);
  if (bracketed) {
    return isRefusedAddress(bracketed[1] ?? "");
  }
  return false;
}

/** Every address a page links to, each once, in the order of the page, within the limit. */
export function collectPageLinks(html: string): string[] {
  const links: string[] = [];
  const attribute = /<a\b[^>]*\bhref="([^"]*)"/g;
  for (const match of html.matchAll(attribute)) {
    // The href of a page is HTML escaped: the checks ask the decoded address.
    const href = (match[1] ?? "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"');
    if (!/^https?:\/\//i.test(href) || links.includes(href)) {
      continue;
    }
    links.push(href);
    if (links.length >= ROUTINE_LIMITS.linksPerTask) {
      break;
    }
  }
  return links;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** The note the page of a routine says beside a link that does not answer. */
export const LINK_DEAD_NOTE = "a link that does not answer";

/** Marks the anchors whose address did not answer, and says beside them why. */
export function markDeadLinks(html: string, dead: readonly string[]): string {
  if (dead.length === 0 || !html.includes("<a")) {
    return html;
  }
  return html.replace(
    /<a\b([^>]*)>([\s\S]*?)<\/a>/g,
    (anchor, attributes: string, text: string) => {
      const href = (/\bhref="([^"]*)"/.exec(attributes)?.[1] ?? "").replace(/&amp;/g, "&");
      if (!dead.includes(href)) {
        return anchor;
      }
      return `<a${attributes} data-link="dead">${text}</a><span class="r-link-dead"> (${LINK_DEAD_NOTE})</span>`;
    },
  );
}

async function checkLink(
  url: string,
  deps: RoutineLinkCheckOptions,
): Promise<"ok" | "dead" | "unread"> {
  const host = hostOf(url);
  if (host === null || isRefusedHost(host)) {
    return "unread";
  }
  let addresses: string[] = [];
  try {
    addresses = await deps.resolveHost(host);
  } catch {
    return "unread";
  }
  if (addresses.length === 0 || addresses.some((address) => isRefusedAddress(address))) {
    return "unread";
  }
  try {
    const answer = await deps.fetchLinks.head(url, ROUTINE_LIMITS.linkTimeoutMs);
    if (answer.status === 404 || answer.status === 410) {
      return "dead";
    }
    // A site that refuses a guest says nothing: any other answer leaves the link unread.
    return answer.status >= 200 && answer.status < 300 ? "ok" : "unread";
  } catch {
    return "unread";
  }
}

/** Asks every link of a page, four at a time, and says which answered, which died, which is unread. */
export async function checkRoutineLinks(
  html: string,
  deps: RoutineLinkCheckOptions,
): Promise<RoutineLinkCheck> {
  const links = collectPageLinks(html);
  const check = { dead: [] as string[], unread: 0 };
  let index = 0;
  const worker = async (): Promise<void> => {
    while (index < links.length) {
      const url = links[index]!;
      index += 1;
      const verdict = await checkLink(url, deps);
      if (verdict === "dead") {
        check.dead.push(url);
      } else if (verdict === "unread") {
        check.unread += 1;
      }
    }
  };
  const workers: Promise<void>[] = [];
  for (let slot = 0; slot < ROUTINE_LIMITS.linkConcurrency; slot += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return {
    checkedAt: deps.now?.().toISOString() ?? new Date().toISOString(),
    dead: check.dead,
    unread: check.unread,
    total: links.length,
  };
}
