import { isIP } from "node:net";
import { Agent as UndiciAgent } from "undici";
import { isWebAddress, addressGivesAwayKey } from "@getpaseo/protocol/projects/guards";
import type { ProjectFoundAddress } from "@getpaseo/protocol/projects/types";

/**
 * The addresses a folder declares: its env files, its manifests and its site configurations name
 * them, and a platform's conventions let one be deduced. An address written in a file is never
 * contacted; one deduced from a platform is asked once with a HEAD before it is shown. Before any
 * request, the host is resolved and refused when a record is this machine, a private range or any
 * reserved one. The fs, the ask and the resolver are injected.
 */

/** Addresses a project exposes, at the most. */
export const PROJECT_FOUND_MAX = 6;

/** How long the ask of a platform may take, at the most. */
export const FOUND_ASK_BOUND_MS = 5000;

/** Characters of any file the folder read keeps, at the most. */
const READ_CAP_CHARS = 262144;

/** The env keys that name a site, with the label each one reads by. */
const SITE_KEY =
  /^(?:VITE_|NEXT_PUBLIC_|NUXT_PUBLIC_|PUBLIC_|REACT_APP_)?(PRODUCTION|STAGING|PREVIEW|SITE|APP)_URL$/i;

/** The files at the root whose lines carry a site address under a site-ish key. */
const SITE_CONFIG_FILES = [
  "astro.config.mjs",
  "docusaurus.config.js",
  "_config.yml",
  "mkdocs.yml",
  "config.toml",
  "next.config.mjs",
] as const;

const COMPOSE_FILES = [
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yaml",
  "compose.yml",
] as const;

export interface FoundAddressesInput {
  root: string;
  fs: {
    readdir(
      path: string,
      options: { withFileTypes: true },
    ): Promise<Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>>;
    /** Reads at `limit` characters at the most: the caller caps every manifest. */
    readFile(path: string, limit: number): Promise<string>;
  };
  /**
   * HEADs an address once within the bound, never following a redirect; answers whether the
   * platform answered for it. `records` are the ones the wave resolved for the host: the ask pins
   * the request to them and never resolves again.
   */
  ask: (url: string, records: readonly string[]) => Promise<boolean>;
  /** The addresses the records of a host resolve to. */
  resolveHost: (hostname: string) => Promise<string[]>;
}

/**
 * The IPv4 ranges that are this machine, private, shared, a documentation model or reserved, as
 * [network, prefix bits]. One table, so a range is refused exactly once.
 */
const REFUSABLE_IPV4_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0, 8], // 0.0.0.0/8, this machine
  [10 << 24, 8], // 10.0.0.0/8, private
  [(100 << 24) + (64 << 16), 10], // 100.64.0.0/10, shared address space
  [127 << 24, 8], // 127.0.0.0/8, loopback
  [(169 << 24) + (254 << 16), 16], // 169.254.0.0/16, link-local
  [(172 << 24) + (16 << 16), 12], // 172.16.0.0/12, private
  [192 << 24, 24], // 192.0.0.0/24, IETF protocol assignments
  [(192 << 24) + (2 << 8), 24], // 192.0.2.0/24, TEST-NET-1
  [(192 << 24) + (88 << 16) + (99 << 8), 24], // 192.88.99.0/24, 6to4 relay
  [(192 << 24) + (168 << 16), 16], // 192.168.0.0/16, private
  [(198 << 24) + (18 << 16), 15], // 198.18.0.0/15, benchmarking
  [(198 << 24) + (51 << 16) + (100 << 8), 24], // 198.51.100.0/24, TEST-NET-2
  [(203 << 24) + (113 << 8), 24], // 203.0.113.0/24, TEST-NET-3
  [224 << 24, 4], // multicast
  [240 << 24, 4], // reserved, broadcast included
];

/**
 * An undici agent whose connection lookup always answers the address that was validated: Node
 * never resolves the host again, so a rebinding cannot land somewhere else. `records` must be the
 * validated ones; the first is used.
 */
export function pinnedDispatcherFor(records: readonly string[]): UndiciAgent {
  const pinned = records[0]!;
  const family = isIP(pinned) === 6 ? 6 : 4;
  const lookup = (
    _hostname: string,
    options: { all?: boolean },
    callback: (
      error: null,
      address: string | { address: string; family: number }[],
      family?: number,
    ) => void,
  ): void => {
    if (options?.all) {
      callback(null, [{ address: pinned, family }]);
      return;
    }
    callback(null, pinned, family);
  };
  const agent = new UndiciAgent({
    connect: {
      autoSelectFamily: false,
      lookup: lookup as unknown as import("node:net").LookupFunction,
    },
    headersTimeout: FOUND_ASK_BOUND_MS,
    bodyTimeout: FOUND_ASK_BOUND_MS,
  });
  // Kept on the agent so a test can call the lookup in both shapes Node asks for.
  (agent as UndiciAgent & { pinnedLookup: typeof lookup }).pinnedLookup = lookup;
  return agent;
}

/** True for an IPv4 record that is this machine, a private range, or a reserved one. */
function isRefusableIpv4(record: string): boolean {
  const parts = record.split(".").map((part) => Number(part));
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true;
  }
  const [a = 0, b = 0, c = 0, d = 0] = parts;
  const address = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  for (const [network, bits] of REFUSABLE_IPV4_RANGES) {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if ((address & mask) === (network & mask)) return true;
  }
  return false;
}

/** A record rewritten so the prefix rules can match it: compressed, lowercase, no leading zeros. */
export function canonicalIPv6(record: string): string | null {
  if (!record.includes(":")) return null;
  const halves = record.split("::");
  if (halves.length > 2) return null;
  const expandSide = (side: string): string[] | null => {
    if (side === "") return [];
    const groups: string[] = [];
    for (const group of side.split(":")) {
      if (group.includes(".")) {
        const v4 = group.split(".").map(Number);
        if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
          return null;
        groups.push(((v4[0]! << 8) | v4[1]!).toString(16));
        groups.push(((v4[2]! << 8) | v4[3]!).toString(16));
        continue;
      }
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
      // Lowercase, and no leading zeros: `0100` reads as `100`, so the prefix rules match it.
      groups.push(group.toLowerCase().replace(/^0+(?=.)/, ""));
    }
    return groups;
  };
  const head = expandSide(halves[0] ?? "");
  const tail = halves.length === 2 ? expandSide(halves[1] ?? "") : [];
  if (head === null || tail === null) return null;
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groups = [...head, ...Array.from({ length: missing }, () => "0"), ...tail];
  } else {
    if (head.length !== 8) return null;
    groups = head;
  }
  // Zero-compress the longest run of zero groups, at least two of them.
  let bestStart = -1;
  let bestLength = 0;
  for (let index = 0; index < groups.length; index++) {
    if (groups[index] !== "0") continue;
    let length = 1;
    while (index + length < groups.length && groups[index + length] === "0") length += 1;
    if (length > bestLength) {
      bestStart = index;
      bestLength = length;
    }
  }
  if (bestLength < 2) return groups.join(":");
  const before = groups.slice(0, bestStart).join(":");
  const after = groups.slice(bestStart + bestLength).join(":");
  return `${before}::${after}`;
}

/** The canonical prefixes that are this machine, private, or reserved, as [prefix, refused]. */
const REFUSABLE_IPV6_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ["64:ff9b:", "NAT64"],
  ["100::", "discard-only"],
  ["2001:0", "2001::/32, Teredo"],
  ["2001::", "2001::/32, Teredo"],
  ["2001:db8:", "2001:db8::/32, documentation"],
  ["2002:", "6to4"],
  ["fc", "unique local"],
  ["fd", "unique local"],
  ["fec", "site-local, deprecated"],
  ["fe8", "link-local"],
  ["fe9", "link-local"],
  ["fea", "link-local"],
  ["feb", "link-local"],
  ["ff", "multicast"],
];

/** The last two groups of a mapped or embedded form, as a dotted IPv4 address. */
function embeddedIpv4Of(groups: readonly string[]): string | null {
  const [high = "0", low = "0"] = groups.slice(-2);
  const highValue = parseInt(high, 16);
  const lowValue = parseInt(low, 16);
  if (!Number.isInteger(highValue) || !Number.isInteger(lowValue)) return null;
  return [(highValue >> 8) & 255, highValue & 255, (lowValue >> 8) & 255, lowValue & 255].join(".");
}

/** True for an IPv6 record that is this machine, a private range, or a reserved one. */
function isRefusableIpv6(record: string): boolean {
  const lowered = record.toLowerCase();
  const mapped = lowered.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped?.[1]) return isRefusableIpv4(mapped[1]);
  // The match runs on the canonical form, so an expanded spelling is refused like its
  // compressed one.
  const canonical = canonicalIPv6(lowered);
  if (canonical === null) return true;
  if (canonical.startsWith("::ffff:")) {
    const embedded = embeddedIpv4Of(canonical.slice("::".length).split(":"));
    return embedded === null ? true : isRefusableIpv4(embedded);
  }
  // The unspecified and the loopback.
  if (canonical === "::" || canonical === "::1") return true;
  if (canonical.startsWith("::")) return true; // deprecated IPv4-compatible forms
  if (REFUSABLE_IPV6_PREFIXES.some(([prefix]) => canonical.startsWith(prefix))) return true;
  return false;
}

/** True for a record that is this machine, a private range, or any reserved or local one. */
export function isRefusableRecord(record: string): boolean {
  const family = isIP(record);
  if (family === 4) return isRefusableIpv4(record);
  if (family === 6) return isRefusableIpv6(record);
  return true;
}

/** The reason an address is refused before its host is even resolved, or null. */
function cheapRefusalOf(url: string): string | null {
  if (!isWebAddress(url)) return "not a web address";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "not an address";
  }
  if (addressGivesAwayKey(url)) return "gives away a key";
  if (parsed.search) return "carries a query";
  if (parsed.hash) return "carries an anchor";
  if (/^\/(?:api\b|graphql\b|v\d+\b|_next\b)/i.test(parsed.pathname)) return "an api path";
  const hostname = parsed.hostname;
  if (!hostname.includes(".")) return "a host without a dot";
  // The parser keeps a trailing root dot: one is stripped before the compare, so `localhost.`
  // is refused by name and never resolved or contacted.
  const name = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  if (name === "localhost" || name.endsWith(".localhost")) return "this machine";
  return null;
}

/**
 * The reason an address is refused, or null when it can be shown. `records` are the ones the wave
 * resolved for the host; a host that answered nothing refuses the address.
 */
function refusalOf(url: string, records: readonly string[] | undefined): string | null {
  const cheap = cheapRefusalOf(url);
  if (cheap) return cheap;
  if (records === undefined || records.length === 0) return "a host that does not resolve";
  if (records.some((record) => isRefusableRecord(record))) return "this machine or a private range";
  return null;
}

/** The first site address a line of a site configuration carries under its key, or null. */
function siteConfigAddress(line: string): string | null {
  return (
    line.match(
      /^\s*(?:site|url|baseURL|site_url|homepage)\s*[:=]\s*["']?(https?:\/\/[^"'\s]+)/i,
    )?.[1] ?? null
  );
}

/** The first web address a line of a manifest carries, or null. */
function lineAddress(line: string): string | null {
  return line.match(/["']?(https?:\/\/[^"'\s]+)/)?.[1] ?? null;
}

/** One address as it is kept: its label, its url, and the file or platform that declared it. */
interface DeclaredAddress {
  label: string;
  url: string;
  source: string;
  /** True when the platform owes the address an answer before it is shown. */
  deduced?: boolean;
}

/** The env keys that name a site, one address each. */
function envAddresses(name: string, lines: string[]): DeclaredAddress[] {
  const declared: DeclaredAddress[] = [];
  for (const line of lines) {
    const matched = line.match(
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^"'\s]*))/,
    );
    const key = matched?.[1];
    const value = (matched?.[2] ?? matched?.[3] ?? matched?.[4] ?? "").trim();
    // `export KEY=` and a bare `KEY=` say nothing.
    if (!key || !value) continue;
    const site = key.match(SITE_KEY);
    if (site?.[1]) declared.push({ label: site[1].toLowerCase(), url: value, source: name });
  }
  return declared;
}

/** The host a CNAME file points at. */
function cnameAddress(content: string | null): DeclaredAddress | null {
  const host = content?.trim();
  return host ? { label: "pages", url: `https://${host}`, source: "CNAME" } : null;
}

/** The aliases a Vercel manifest keeps, written there by its owner. */
function vercelAddresses(content: string | null, name: string): DeclaredAddress[] {
  if (!content) return [];
  let manifest: { alias?: unknown };
  try {
    manifest = JSON.parse(content) as { alias?: unknown };
  } catch {
    return [];
  }
  const given = manifest.alias;
  const raw: unknown[] = Array.isArray(given) ? given : [];
  if (typeof given === "string") raw.push(given);
  const declared: DeclaredAddress[] = [];
  for (const alias of raw) {
    if (typeof alias !== "string") continue;
    declared.push({
      label: "vercel",
      url: isWebAddress(alias) ? alias : `https://${alias}`,
      source: name,
    });
  }
  return declared;
}

/**
 * A Wrangler project name, as the platform accepts it: letters, digits, hyphens and underscores.
 * Anything else (a domain, a path) is refused: the deduced address is built from it.
 */
const WRANGLER_NAME = /^[A-Za-z0-9_-]+$/;

/** The workers.dev address the conventions of a Wrangler project deduce, or null. */
function deducedWranglerAddress(content: string | null, name: string): DeclaredAddress | null {
  let project: string | null = null;
  if (name.endsWith(".json")) {
    try {
      const parsed = JSON.parse(content ?? "") as { name?: unknown };
      project = typeof parsed.name === "string" ? parsed.name : null;
    } catch {
      return null;
    }
  } else {
    project = content?.match(/^\s*name\s*=\s*["']([^"']+)["']/m)?.[1] ?? null;
  }
  // A route written in the file is a written address, not a deduced one.
  if (!project || !WRANGLER_NAME.test(project) || content?.match(/https?:\/\/\S+/)) return null;
  return { label: "app", url: `https://${project}.workers.dev`, source: "wrangler", deduced: true };
}

/** The addresses the lines of a manifest carry. */
function lineAddresses(name: string, lines: string[], label: string): DeclaredAddress[] {
  const declared: DeclaredAddress[] = [];
  for (const line of lines) {
    // A comment line says nothing.
    if (line.trimStart().startsWith("#")) continue;
    const url = siteConfigAddress(line) ?? lineAddress(line);
    if (url) declared.push({ label, url, source: name });
  }
  return declared;
}

/** The reader of a folder, as the callers see it. */
interface AddressReader {
  read(name: string): Promise<string | null>;
  ask(url: string, records: readonly string[]): Promise<boolean>;
}

/** The addresses one file declares, a deduced one asked once before it is kept. */
async function addressesOfFile(name: string, reader: AddressReader): Promise<DeclaredAddress[]> {
  if (name === "package.json") return [];
  if (name.startsWith(".env")) {
    return envAddresses(name, (await reader.read(name))?.split("\n") ?? []);
  }
  if (name === "CNAME") {
    const declared = cnameAddress(await reader.read(name));
    return declared ? [declared] : [];
  }
  if (name === "vercel.json") {
    return vercelAddresses(await reader.read(name), name);
  }
  if (name === "wrangler.toml" || name === "wrangler.json") {
    // A wrangler.jsonc holds comments a naive parse cannot answer for, so it is not read.
    const declared = deducedWranglerAddress(await reader.read(name), name);
    return declared ? [declared] : [];
  }
  if ((COMPOSE_FILES as readonly string[]).includes(name)) {
    return lineAddresses(name, (await reader.read(name))?.split("\n") ?? [], "app");
  }
  if ((SITE_CONFIG_FILES as readonly string[]).includes(name)) {
    return lineAddresses(name, (await reader.read(name))?.split("\n") ?? [], "site");
  }
  return [];
}

/** The host of each declared address, keyed by its trimmed form, the form every keeper asks by. */
function hostsOfAddresses(addresses: readonly DeclaredAddress[]): Map<string, string> {
  const hostsOf = new Map<string, string>();
  for (const { url } of addresses) {
    const trimmed = url.trim().replace(/\/$/, "");
    // An address the guards refuse outright is refused before the resolver is ever asked.
    if (!trimmed || cheapRefusalOf(trimmed)) continue;
    try {
      const hostname = new URL(trimmed).hostname;
      if (hostname) hostsOf.set(trimmed, hostname);
    } catch {
      // Not an address: the refusal says so.
    }
  }
  return hostsOf;
}

/**
 * The addresses the folder declares, six at the most, the homepage of the manifest last. A written
 * address is never contacted; a deduced one is asked once and shown only when the platform
 * answered for it. `source` names the file that declared the address, or the platform.
 */
export async function readFoundAddresses(
  input: FoundAddressesInput,
): Promise<ProjectFoundAddress[]> {
  let entries: Array<{ name: string }> = [];
  try {
    entries = (await input.fs.readdir(input.root, { withFileTypes: true })).filter((entry) =>
      entry.isFile(),
    );
  } catch {
    return [];
  }
  const read = async (name: string): Promise<string | null> => {
    try {
      // The read itself stops at 256 KB: a file that big says nothing useful.
      return await input.fs.readFile(`${input.root}/${name}`, READ_CAP_CHARS);
    } catch {
      return null;
    }
  };
  const reader: AddressReader = {
    read,
    ask: input.ask,
  };

  const declared: DeclaredAddress[] = [];
  let deduced: DeclaredAddress | null = null;
  for (const entry of entries) {
    for (const address of await addressesOfFile(entry.name, reader)) {
      // One HEAD per project: only the first deduced address is asked.
      if (address.deduced) {
        deduced ??= address;
        continue;
      }
      declared.push(address);
    }
  }
  // The homepage of the manifest reads last: an env key that names the same site keeps its source.
  const manifest = await read("package.json");
  if (manifest) {
    try {
      const homepage = (JSON.parse(manifest) as { homepage?: unknown }).homepage;
      if (typeof homepage === "string") {
        declared.push({ label: "homepage", url: homepage, source: "package.json" });
      }
    } catch {
      // A manifest that is not JSON says nothing.
    }
  }

  // The hosts of the addresses of one project resolve together: a resolver that hangs costs the
  // project one bound, not one bound per address.
  const hostsOf = hostsOfAddresses(declared.concat(deduced ? [deduced] : []));
  const recordsByHost = new Map<string, string[]>();
  await Promise.all(
    Array.from(new Set(hostsOf.values()), async (hostname) => {
      try {
        recordsByHost.set(hostname, await input.resolveHost(hostname));
      } catch {
        recordsByHost.set(hostname, []);
      }
    }),
  );
  const recordsOf = (url: string): readonly string[] | undefined => {
    const hostname = hostsOf.get(url);
    return hostname === undefined ? undefined : recordsByHost.get(hostname);
  };
  // Every keeper walks the same refusals: the cheap ones over the address as written, the record
  // ones over the wave's answer for its host.
  const refused = (url: string): string | null => refusalOf(url, recordsOf(url));

  const found: ProjectFoundAddress[] = [];
  const seen = new Set<string>();
  const keepOne = ({ label, url, source }: DeclaredAddress): void => {
    const trimmed = url.trim().replace(/\/$/, "");
    if (!trimmed || seen.has(trimmed) || found.length >= PROJECT_FOUND_MAX) return;
    if (refused(trimmed)) return;
    seen.add(trimmed);
    found.push({ url: trimmed, label, source });
  };
  for (const address of declared) keepOne(address);
  // The deduced address is asked last, once per project, after the written ones are kept.
  if (deduced) {
    const trimmed = deduced.url.trim().replace(/\/$/, "");
    const records = recordsOf(trimmed) ?? [];
    if (!seen.has(trimmed) && found.length < PROJECT_FOUND_MAX && !refused(trimmed)) {
      if (await input.ask(trimmed, records)) {
        seen.add(trimmed);
        found.push({ url: trimmed, label: deduced.label, source: deduced.source });
      }
    }
  }
  return found;
}
