import { Agent, request } from "undici";
import { lookup } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";
import type { RoutineLinkFetcher, RoutineLinkResolver } from "./routine-links.js";
import { isRefusedAddress } from "./routine-links.js";

/**
 * The real asks of the checks of the links: the host is resolved and judged first, then each
 * request is pinned to the address that was resolved (a second resolution would be a rebinding)
 * through an undici Agent whose lookup answers the validated record only. The request is a HEAD
 * with no header but a User-Agent of paseo, eight seconds, and it never follows a redirect.
 */

const USER_AGENT = "paseo";
const TIMEOUT_MS = 8_000;

function addressFamily(address: string): 4 | 6 | null {
  if (isIPv4(address)) return 4;
  if (isIPv6(address)) return 6;
  return null;
}

/** The resolver of the checks: every address of the host, judged as the links judge them. */
export function createRoutineLinkResolver(): RoutineLinkResolver {
  return async (host) => {
    if (isIPv4(host) || isIPv6(host)) {
      return [host];
    }
    const answer = await lookup(host, { all: true, verbatim: true });
    return answer.map((entry) => entry.address);
  };
}

/** The fetcher of the checks: a HEAD pinned to one validated address, no redirect followed. */
export function createRoutineLinkFetcher(): RoutineLinkFetcher {
  const agent = new Agent({
    connect: {
      timeout: TIMEOUT_MS,
      // The lookup answers the validated record only: Node never re-resolves the host.
      lookup: (
        hostname: string,
        options: import("node:dns").LookupOptions,
        callback: (
          error: NodeJS.ErrnoException | null,
          address: string | import("node:dns").LookupAddress[],
          family?: number,
        ) => void,
      ) => {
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
            const want6 = options.family === 6;
            const picked =
              answer.find((entry) => (want6 ? entry.family === 6 : entry.family === 4)) ??
              answer[0];
            if (!picked || isRefusedAddress(picked.address)) {
              callback(new Error(`Refused address for ${host}`), "");
              return;
            }
            callback(null, picked.address, picked.family);
          } catch (error) {
            const errnoError = Object.assign(
              error instanceof Error ? error : new Error(String(error)),
              {
                code: "EAI_AGAIN",
              },
            ) as NodeJS.ErrnoException;
            callback(errnoError, "");
          }
        })();
      },
    },
  });
  return {
    head: async (url: string, timeoutMs: number) => {
      const answer = await request(url, {
        method: "HEAD",
        dispatcher: agent,
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
        headers: { "user-agent": USER_AGENT },
      });
      // The body is never read; the answer header alone decides.
      answer.body.destroy();
      return { status: answer.statusCode };
    },
  };
}
