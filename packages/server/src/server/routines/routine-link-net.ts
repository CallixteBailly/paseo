import { Agent, request } from "undici";
import { lookup } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";
import type { RoutineLinkFetcher, RoutineLinkResolver } from "./routine-links.js";
import { isRefusedAddress } from "./routine-links.js";

/** How long a resolution of a host may take: past it, the link is unread. */
export const RESOLVER_BOUND_MS = 5_000;

/** The resolver of the checks: every address of the host, bounded, judged as the links judge them. */
export function createRoutineLinkResolver(): RoutineLinkResolver {
  return async (host) => {
    if (isIPv4(host) || isIPv6(host)) {
      return [host];
    }
    const resolution = lookup(host, { all: true, verbatim: true });
    const timer = new Promise<never>((_, reject) => {
      const id = setTimeout(() => {
        reject(new Error(`The resolution of ${host} did not answer in time`));
      }, RESOLVER_BOUND_MS);
      // The timer is cleared when the resolution settles: no timer outlives its ask.
      resolution.then(
        () => clearTimeout(id),
        () => clearTimeout(id),
      );
    });
    const answer = await Promise.race([resolution, timer]);
    return answer.map((entry) => entry.address);
  };
}

/**
 * The real asks of the checks of the links: every connection of the undici Agent resolves the
 * host again through a lookup that judges each address as the links judge them, so no address
 * of this machine or of a private range is ever dialled. The request is a HEAD with no header
 * but a User-Agent of paseo, eight seconds, and it never follows a redirect.
 */

const USER_AGENT = "paseo";
const TIMEOUT_MS = 8_000;

function addressFamily(address: string): 4 | 6 | null {
  if (isIPv4(address)) return 4;
  if (isIPv6(address)) return 6;
  return null;
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | import("node:dns").LookupAddress[],
  family?: number,
) => void;

/**
 * The default pinned lookup: it resolves the host and refuses the records the links never ask.
 * Node asks the lookup with all: true and expects the list of records back; the pair branch of
 * the callback never runs on this stack and is kept harmless.
 */
function pinnedLookup(
  hostname: string,
  options: import("node:dns").LookupOptions,
  callback: LookupCallback,
): void {
  void (async () => {
    try {
      const host = String(hostname);
      if (isIPv4(host) || isIPv6(host)) {
        const family = addressFamily(host);
        if (family === null) {
          callback(new Error(`Refused address: ${host}`), "");
          return;
        }
        callback(null, host, family);
        return;
      }
      const answer = await lookup(host, { all: true, verbatim: true });
      const validated = answer.filter((entry) => !isRefusedAddress(entry.address));
      if (validated.length === 0) {
        callback(new Error(`Refused address for ${host}`), "");
        return;
      }
      if (options.all === true) {
        callback(
          null,
          validated.map((entry) => ({ address: entry.address, family: entry.family })),
        );
        return;
      }
      const picked =
        validated.find((entry) => entry.family === (options.family ?? 4)) ?? validated[0];
      callback(null, picked.address, picked.family);
    } catch (error) {
      const errnoError = Object.assign(error instanceof Error ? error : new Error(String(error)), {
        code: "EAI_AGAIN",
      }) as NodeJS.ErrnoException;
      callback(errnoError, "");
    }
  })();
}

/** The fetcher of the checks: a HEAD whose every connection is validated, no redirect followed. */
export function createRoutineLinkFetcher(
  options: { lookup?: typeof pinnedLookup } = {},
): RoutineLinkFetcher & { close(): Promise<void> } {
  const agent = new Agent({
    connect: {
      timeout: TIMEOUT_MS,
      // The lookup judges every address at connection time: the host is resolved again for
      // each connection, and only an address the links may ask is ever dialled.
      lookup: options.lookup ?? pinnedLookup,
    },
  });
  return {
    /** Closes the dispatcher of undici; a check asked after it refuses cleanly. */
    close: async (): Promise<void> => {
      await agent.close();
    },
    // One bound of eight seconds for the whole ask, combined with the signal of the service.
    head: async (url: string, timeoutMs: number, signal?: AbortSignal) => {
      const combined =
        signal === undefined
          ? AbortSignal.timeout(timeoutMs)
          : AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]);
      const answer = await request(url, {
        method: "HEAD",
        dispatcher: agent,
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
        signal: combined,
        headers: { "user-agent": USER_AGENT },
      });
      // The body is drained, never destroyed: destroy alone raises an unhandled error event
      // after an ordinary answer. The answer header alone decides.
      await answer.body.dump();
      return { status: answer.statusCode };
    },
  };
}
