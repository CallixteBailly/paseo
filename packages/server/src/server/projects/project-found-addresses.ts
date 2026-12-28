import { isIP } from "node:net";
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
    readFile(path: string, encoding: "utf8"): Promise<string>;
  };
  /** HEADs an address once within the bound, never following a redirect; answers whether the platform answered for it. */
  ask: (url: string) => Promise<boolean>;
  /** The addresses the records of a host resolve to. */
  resolveHost: (hostname: string) => Promise<string[]>;
}

/** True for an IPv4 record that is this machine, a private range, or a reserved one. */
function isRefusableIpv4(record: string): boolean {
  const [a = 0, b = 0] = record.split(".").map((part) => Number(part));
  if (a === 0 || a === 127 || a === 10 || a === 169 || a === 224 || a >= 240) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** True for an IPv6 record that is this machine, a private range, or a reserved one. */
function isRefusableIpv6(record: string): boolean {
  const lowered = record.toLowerCase();
  const mapped = lowered.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped?.[1]) return isRefusableIpv4(mapped[1]);
  if (lowered === "::" || lowered === "::1") return true;
  if (lowered.startsWith("fc") || lowered.startsWith("fd")) return true;
  if (["fe8", "fe9", "fea", "feb"].some((head) => lowered.startsWith(head))) return true;
  if (lowered.startsWith("ff")) return true;
  return false;
}

/** True for a record that is this machine, a private range, or any reserved or local one. */
export function isRefusableRecord(record: string): boolean {
  const family = isIP(record);
  if (family === 4) return isRefusableIpv4(record);
  if (family === 6) return isRefusableIpv6(record);
  return true;
}

/** The reason an address is refused, or null when it can be shown. */
function refusalOf(
  url: string,
  resolveHost: FoundAddressesInput["resolveHost"],
): Promise<string | null> {
  return (async () => {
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
    if (hostname === "localhost" || hostname.endsWith(".localhost")) return "this machine";
    const records = await resolveHost(hostname);
    if (records.length === 0) return "a host that does not resolve";
    if (records.some((record) => isRefusableRecord(record)))
      return "this machine or a private range";
    return null;
  })();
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
}

/** The env keys that name a site, one address each. */
function envAddresses(name: string, lines: string[]): DeclaredAddress[] {
  const declared: DeclaredAddress[] = [];
  for (const line of lines) {
    const matched = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?([^"'\s]+)["']?/);
    const key = matched?.[1];
    if (!key) continue;
    const site = key.match(SITE_KEY);
    if (site?.[1])
      declared.push({ label: site[1].toLowerCase(), url: matched?.[2] ?? "", source: name });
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

/** The workers.dev address the conventions of a Wrangler project deduce, or null. */
function deducedWranglerAddress(content: string | null): DeclaredAddress | null {
  const named = content?.match(/^\s*name\s*=\s*["']([^"']+)["']/m)?.[1];
  // A route written in the file is a written address, not a deduced one.
  if (!named || content?.match(/https?:\/\/\S+/)) return null;
  return { label: "app", url: `https://${named}.workers.dev`, source: "wrangler" };
}

/** The addresses the lines of a manifest carry. */
function lineAddresses(name: string, lines: string[], label: string): DeclaredAddress[] {
  const declared: DeclaredAddress[] = [];
  for (const line of lines) {
    const url = siteConfigAddress(line) ?? lineAddress(line);
    if (url) declared.push({ label, url, source: name });
  }
  return declared;
}

/** The reader of a folder, as the callers see it. */
interface AddressReader {
  read(name: string): Promise<string | null>;
  ask(url: string): Promise<boolean>;
  refuse(url: string): Promise<string | null>;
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
  if (name.startsWith("wrangler.")) {
    const declared = deducedWranglerAddress(await reader.read(name));
    if (!declared) return [];
    // A platform answers for the address its conventions deduce, or the address stays hidden.
    if (await reader.refuse(declared.url)) return [];
    return (await reader.ask(declared.url)) ? [declared] : [];
  }
  if ((COMPOSE_FILES as readonly string[]).includes(name)) {
    return lineAddresses(name, (await reader.read(name))?.split("\n") ?? [], "app");
  }
  if ((SITE_CONFIG_FILES as readonly string[]).includes(name)) {
    return lineAddresses(name, (await reader.read(name))?.split("\n") ?? [], "site");
  }
  return [];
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
      return await input.fs.readFile(`${input.root}/${name}`, "utf8");
    } catch {
      return null;
    }
  };
  const reader: AddressReader = {
    read,
    ask: input.ask,
    refuse: (url) => refusalOf(url, input.resolveHost),
  };

  const declared: DeclaredAddress[] = [];
  for (const entry of entries) {
    declared.push(...(await addressesOfFile(entry.name, reader)));
  }
  // The homepage of the manifest reads last: an env key that names the same site keeps its source.
  const manifest = await read("package.json");
  if (manifest) {
    const homepage = (JSON.parse(manifest) as { homepage?: unknown }).homepage;
    if (typeof homepage === "string") {
      declared.push({ label: "homepage", url: homepage, source: "package.json" });
    }
  }

  const found: ProjectFoundAddress[] = [];
  const seen = new Set<string>();
  for (const { label, url, source } of declared) {
    const trimmed = url.trim().replace(/\/$/, "");
    if (!trimmed || seen.has(trimmed) || found.length >= PROJECT_FOUND_MAX) continue;
    if (await reader.refuse(trimmed)) continue;
    seen.add(trimmed);
    found.push({ url: trimmed, label, source });
  }
  return found;
}
