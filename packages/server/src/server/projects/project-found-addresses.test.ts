import type { UndiciAgent } from "undici";
import { describe, expect, it } from "vitest";
import {
  canonicalIPv6,
  isRefusableRecord,
  pinnedDispatcherFor,
  readFoundAddresses,
  type FoundAddressesInput,
} from "./project-found-addresses.js";

type LookupCallback = (
  error: null,
  address: string | Array<{ address: string; family: number }>,
  family?: number,
) => void;

const ROOT = "/tmp/paseo-found-root";

/** An fs that keeps files in memory: every folder is the root, so the names are the keys. */
function memoryFiles(files: Record<string, string>): FoundAddressesInput["fs"] {
  return {
    async readdir() {
      return Object.keys(files).map((name) => ({
        name,
        isDirectory: () => false,
        isFile: () => true,
      }));
    },
    async readFile(path, limit) {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const text = files[name];
      if (text === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return text.length > limit ? text.slice(0, limit) : text;
    },
  };
}

function input(
  files: Record<string, string>,
  over: Partial<FoundAddressesInput> = {},
): FoundAddressesInput {
  return {
    root: ROOT,
    fs: memoryFiles(files),
    ask: async () => false,
    resolveHost: async (hostname) =>
      hostname === "private.corp" ? ["10.0.0.7"] : ["93.184.216.34"],
    ...over,
  };
}

describe("readFoundAddresses", () => {
  it("reads a production address from an env file", async () => {
    const found = await readFoundAddresses(
      input({
        ".env.production": "PRODUCTION_URL=https://app.example.com\nSECRET_TOKEN=abc123def456\n",
        "package.json": JSON.stringify({ name: "app", homepage: "https://app.example.com/" }),
      }),
    );
    // Six at the most is not the issue here: one address, kept once, under two names.
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      url: "https://app.example.com",
      label: "production",
      source: ".env.production",
    });
  });

  it("refuses this machine, a credential, a query, an anchor, an api path, a non-web scheme, a host without a dot", async () => {
    const found = await readFoundAddresses(
      input({
        ".env": [
          "SITE_URL=http://localhost:3000",
          "PUBLIC_APP_URL=http://app.localhost:3000",
          "PUBLIC_SITE_URL=http://localhost.:3000",
          "PUBLIC_PRODUCTION_URL=http://app.localhost.:3000",
          "APP_URL=https://app.example.com/?token=abc123def456",
          "PRODUCTION_URL=https://app.example.com/?page=2",
          "STAGING_URL=https://app.example.com/#top",
          "PREVIEW_URL=https://app.example.com/api/v1",
          "NEXT_PUBLIC_APP_URL=ftp://app.example.com",
          "VITE_APP_URL=http://intranet",
        ].join("\n"),
      }),
    );
    // Every refusal above rides on a key the reader parses, so the folder keeps nothing.
    expect(found).toEqual([]);
  });

  it("an address written with a trailing slash is kept, trimmed to its address", async () => {
    const found = await readFoundAddresses(
      input({ ".env": "SITE_URL=https://app.example.com/\n" }),
    );
    expect(found.map((address) => address.url)).toEqual(["https://app.example.com"]);
  });

  it("an address of a private range is never asked", async () => {
    const asked: string[] = [];
    const found = await readFoundAddresses(
      input(
        {
          "wrangler.toml": 'name = "app"\n',
          ".env": "APP_URL=https://private.corp\n",
        },
        {
          ask: async (url) => {
            asked.push(url);
            return true;
          },
          resolveHost: async (hostname) =>
            hostname.endsWith("workers.dev") ? ["192.168.1.10"] : ["10.0.0.7"],
        },
      ),
    );
    expect(found).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("an address written in a file is never contacted, one deduced from a platform is asked once with HEAD", async () => {
    const asked: string[] = [];
    const found = await readFoundAddresses(
      input(
        {
          "wrangler.toml": 'name = "my-app"\ncompatibility_date = "2026-01-01"\n',
          CNAME: "pages.example.com",
        },
        {
          ask: async (url) => {
            asked.push(url);
            return url === "https://my-app.workers.dev";
          },
        },
      ),
    );
    // The written CNAME stands without a contact; the deduced one answered for itself once.
    expect(asked).toEqual(["https://my-app.workers.dev"]);
    // The written addresses are kept first; the deduced one is asked and kept last.
    expect(found.map((address) => [address.label, address.url])).toEqual([
      ["pages", "https://pages.example.com"],
      ["app", "https://my-app.workers.dev"],
    ]);
    // The platform that does not answer leaves the deduced address hidden.
    const hidden = await readFoundAddresses(
      input({ "wrangler.toml": 'name = "my-app"\n' }, { ask: async () => false }),
    );
    expect(hidden.filter((address) => address.source === "wrangler")).toEqual([]);
  });

  it("six at most, kept by the caller for one minute", async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 9; index++) {
      files[`.env.${index}`] = `SITE_URL=https://site-${index}.example.com\n`;
    }
    const found = await readFoundAddresses(input(files));
    expect(found).toHaveLength(6);
  });
});

describe("pinnedDispatcherFor", () => {
  const lookupOf = (
    records: readonly string[],
  ): {
    lookup: (
      hostname: string,
      options: { all?: boolean; hints?: number },
      callback: LookupCallback,
    ) => void;
    close: () => Promise<void>;
  } => {
    const agent = pinnedDispatcherFor(records) as UndiciAgent & {
      pinnedLookup: (
        hostname: string,
        options: { all?: boolean; hints?: number },
        callback: LookupCallback,
      ) => void;
    };
    return { lookup: agent.pinnedLookup, close: () => agent.close() };
  };

  it("answers the array of records when Node asks with all: true", async () => {
    const { lookup, close } = lookupOf(["127.0.0.1"]);
    try {
      lookup("validated.example", { all: true, hints: 1024 }, (error, address, family) => {
        expect(error).toBeNull();
        expect(address).toEqual([{ address: "127.0.0.1", family: 4 }]);
        expect(family).toBeUndefined();
      });
    } finally {
      await close();
    }
  });

  it("answers the address and its family when Node asks without all", async () => {
    const { lookup, close } = lookupOf(["::1"]);
    try {
      lookup("validated.example", { hints: 1024 }, (error, address, family) => {
        expect(error).toBeNull();
        expect(address).toBe("::1");
        expect(family).toBe(6);
      });
    } finally {
      await close();
    }
  });
});

describe("isRefusableRecord", () => {
  it("refuses the machine and every reserved range, one by range", () => {
    for (const record of [
      "0.0.0.0",
      "0.1.2.3",
      "10.1.2.3",
      "100.64.1.1",
      "127.0.0.1",
      "169.254.1.1",
      "172.16.0.9",
      "192.0.0.9",
      "192.0.2.9",
      "192.88.99.9",
      "192.168.0.1",
      "198.18.0.1",
      "198.51.100.9",
      "203.0.113.9",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "::12.34.56.78",
      "64:ff9b::7f00:1",
      "2002:0a00:0001::",
      "fec0::1",
      "100::1",
      "2001::1",
      "2001:0:0:0:0:0:0:2",
      "2001:db8::1",
      "100:0:0:0:0:0:0:1",
      "2001:0db8:0000:0000:0000:0000:0000:0001",
      "100::1",
      "2001::1",
      "2001:db8::1",
      "fe80::1",
      "fd00::1",
      "ff02::1",
      "::ffff:192.168.1.1",
      "not-an-address",
    ]) {
      expect(isRefusableRecord(record), record).toBe(true);
    }
    expect(isRefusableRecord("8.8.8.8")).toBe(false);
    expect(isRefusableRecord("2606:4700::6810:84e5")).toBe(false);
    // Google's own range stays public: making it refused must fail here first.
    expect(isRefusableRecord("2001:4860::6810:84e5")).toBe(false);
  });

  it("refuses the reserved ranges written with leading zeros or in upper case", () => {
    for (const record of ["2001:DB8::1", "0100::1", "00fc::1", "064:ff9b::1.2.3.4"]) {
      expect(isRefusableRecord(record), record).toBe(true);
    }
  });
});

describe("canonicalIPv6", () => {
  it("rewrites a record to its canonical form: lower case, no leading zeros, compressed", () => {
    expect(canonicalIPv6("2001:DB8::1")).toBe("2001:db8::1");
    expect(canonicalIPv6("0100::1")).toBe("100::1");
    expect(canonicalIPv6("00fc::1")).toBe("fc::1");
    expect(canonicalIPv6("064:ff9b::1.2.3.4")).toBe("64:ff9b::102:304");
    // A zero group written 0000 is seen as zero, so the run compresses.
    expect(canonicalIPv6("0000:0000:0000:0000:0000:0000:0000:0001")).toBe("::1");
    expect(canonicalIPv6("2001:0db8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8::1");
  });
});
