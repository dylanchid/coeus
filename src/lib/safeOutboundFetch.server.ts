import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

export type AddressResolver = typeof dnsLookup;

export class UnsafeOutboundUrlError extends Error {
  constructor(message = "URL points to a private or otherwise unsafe address") {
    super(message);
    this.name = "UnsafeOutboundUrlError";
  }
}

export class OutboundResponseTooLargeError extends Error {
  constructor() {
    super("Outbound response exceeds the configured byte limit");
    this.name = "OutboundResponseTooLargeError";
  }
}

function ipv4IsUnsafe(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return true;
  const [a, b, c] = octets;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 0) ||
    (a === 192 && b === 168) || (a === 192 && b === 2) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0 && c === 113);
}

function ipv6Groups(address: string): number[] | null {
  const withoutZone = address.split("%")[0] ?? address;
  const [left = "", right = ""] = withoutZone.toLowerCase().split("::");
  if (withoutZone.split("::").length > 2) return null;
  const expandPart = (part: string, isTail: boolean): string[] | null => {
    if (!part) return [];
    const segments = part.split(":");
    const last = segments[segments.length - 1] ?? "";
    if (isTail && last.includes(".")) {
      const octets = last.split(".").map(Number);
      if (octets.length !== 4 || octets.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) return null;
      const hi = ((octets[0] << 8) | octets[1]).toString(16);
      const lo = ((octets[2] << 8) | octets[3]).toString(16);
      return [...segments.slice(0, -1), hi, lo];
    }
    return segments;
  };
  const leftParts = expandPart(left, !withoutZone.includes("::"));
  const rightParts = expandPart(right, true);
  if (!leftParts || !rightParts) return null;
  if (leftParts.length + rightParts.length > 8) return null;
  const parts = withoutZone.includes("::")
    ? [...leftParts, ...Array(8 - leftParts.length - rightParts.length).fill("0"), ...rightParts]
    : leftParts;
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.map((part) => Number.parseInt(part, 16));
}

function embeddedIpv4IsUnsafe(hi: number, lo: number): boolean {
  return ipv4IsUnsafe(`${hi >>> 8}.${hi & 255}.${lo >>> 8}.${lo & 255}`);
}

function ipv6IsUnsafe(address: string): boolean {
  const groups = ipv6Groups(address);
  if (!groups) return true;
  const [first, second] = groups;
  if (groups.every((part) => part === 0) ||
    (groups.slice(0, 7).every((part) => part === 0) && groups[7] === 1) ||
    (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 ||
    (first & 0xff00) === 0xff00 ||
    (first === 0x2001 && second === 0x0db8) ||
    (first === 0x2001 && second === 0x0000) || // Teredo tunnel (2001::/32)
    (first === 0x0064 && second === 0xff9b && groups[2] === 0x0001)) return true; // Local-use NAT64 (64:ff9b:1::/48)

  // 6to4 (2002::/16) embeds an IPv4 address in groups[1..2].
  if (first === 0x2002 && embeddedIpv4IsUnsafe(groups[1], groups[2])) return true;

  // NAT64 well-known prefix (64:ff9b::/96) embeds an IPv4 address in groups[6..7].
  if (first === 0x0064 && second === 0xff9b && groups.slice(2, 6).every((part) => part === 0)) {
    return embeddedIpv4IsUnsafe(groups[6], groups[7]);
  }

  // IPv4-compatible and IPv4-mapped literals can encode a private IPv4
  // address without containing dotted decimal text (for example ::ffff:7f00:1).
  const compatible = groups.slice(0, 6).every((part) => part === 0);
  const mapped = groups.slice(0, 5).every((part) => part === 0) && groups[5] === 0xffff;
  if (compatible || mapped) {
    return embeddedIpv4IsUnsafe(groups[6], groups[7]);
  }
  return false;
}

export function isUnsafeIp(address: string): boolean {
  return isIP(address) === 4 ? ipv4IsUnsafe(address) : isIP(address) === 6 ? ipv6IsUnsafe(address) : true;
}

function hostnameForIpCheck(hostname: string): string {
  if (hostname.startsWith("[") && hostname.endsWith("]")) return hostname.slice(1, -1);
  return hostname;
}

async function validatedAddresses(hostname: string, resolve: AddressResolver = dnsLookup) {
  const ipHost = hostnameForIpCheck(hostname);
  const addresses = isIP(ipHost)
    ? [{ address: ipHost, family: isIP(ipHost) as 4 | 6 }]
    : await resolve(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isUnsafeIp(address))) throw new UnsafeOutboundUrlError();
  return addresses;
}

/** SSRF guard for HTTP and HTTPS targets (e.g. bulk link resolve before fetch). */
export async function isOutboundUrlAllowed(value: string, resolve: AddressResolver = dnsLookup): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || !url.hostname) {
    return false;
  }
  try {
    await validatedAddresses(url.hostname, resolve);
    return true;
  } catch {
    return false;
  }
}

export async function validatedHttpsUrl(value: string, resolve: AddressResolver = dnsLookup): Promise<{ url: URL; address: string; family: 4 | 6 }> {
  let url: URL;
  try { url = new URL(value); } catch { throw new UnsafeOutboundUrlError("URL is not valid"); }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) {
    throw new UnsafeOutboundUrlError("URL must be a credential-free HTTPS URL");
  }
  const addresses = await validatedAddresses(url.hostname, resolve);
  const selected = addresses[0]!;
  return { url, address: selected.address, family: selected.family as 4 | 6 };
}

/**
 * A `net`/`https` lookup hook that always resolves to one pre-validated
 * address. Node's autoSelectFamily (default since Node 20) invokes the hook
 * with `{ all: true }` and expects the callback to receive an array of
 * `LookupAddress`; the legacy single-address callback shape then throws
 * "Invalid IP address: undefined". Support both call styles.
 */
export function fixedAddressLookup(address: string, family: 4 | 6) {
  return (_hostname: string, options: { all?: boolean } | ((...args: unknown[]) => void), maybeCallback?: (...args: unknown[]) => void) => {
    const callback = (typeof options === "function" ? options : maybeCallback) as (...args: unknown[]) => void;
    const all = typeof options === "object" && options?.all;
    if (all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
}

/**
 * Fetch through a DNS answer that was checked immediately beforehand. Passing
 * that answer to https.request's lookup hook prevents a second hostname lookup
 * between validation and connection (the DNS-rebinding window).
 */
function responseHeaders(raw: NodeJS.Dict<string | string[]>): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

/**
 * Fetches over HTTPS against a pre-validated address. `maxBytes === 0` resolves as
 * soon as the response headers arrive and discards the body — use it when only the
 * status and headers matter (e.g. an embed-policy probe) so a large page is never
 * downloaded just to be thrown away.
 */
export async function fetchValidatedHttps(
  url: URL,
  address: string,
  family: 4 | 6,
  init: RequestInit,
  maxBytes = 5 * 1024 * 1024
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => { headers[name] = value; });
    const request = httpsRequest(url, {
      method: init.method ?? "GET",
      headers,
      lookup: fixedAddressLookup(address, family) as unknown as Parameters<typeof httpsRequest>[1]["lookup"],
      signal: init.signal as AbortSignal | undefined,
    }, (response) => {
      if (maxBytes === 0) {
        const status = response.statusCode ?? 0;
        const collected = responseHeaders(response.headers);
        response.on("error", () => {}); // headers are already in hand; a torn-down body is expected
        response.destroy();
        resolve(new Response(null, { status, headers: collected }));
        return;
      }
      const chunks: Buffer[] = [];
      let receivedBytes = 0;
      response.on("data", (chunk: Buffer) => {
        receivedBytes += chunk.length;
        if (receivedBytes > maxBytes) {
          response.destroy(new OutboundResponseTooLargeError());
          return;
        }
        chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => {
        resolve(new Response(Buffer.concat(chunks), {
          status: response.statusCode ?? 0,
          headers: responseHeaders(response.headers),
        }));
      });
    });
    request.on("error", reject);
    request.end();
  });
}

export interface RedirectFetchOptions {
  init?: RequestInit;
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  resolve?: AddressResolver;
  onUnsafeUrl?: (error: UnsafeOutboundUrlError) => Error;
  tooManyRedirectsMessage?: string;
}

/**
 * Fetches an HTTPS URL with manual redirect following, re-validating every
 * redirect target's resolved IP before connecting and enforcing a single
 * overall deadline across all hops.
 */
export async function fetchValidatedHttpsWithRedirects(
  initialUrl: string,
  options: RedirectFetchOptions = {},
): Promise<{ response: Response; url: URL }> {
  const maxRedirects = options.maxRedirects ?? 5;
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const resolve = options.resolve ?? dnsLookup;
  const deadline = Date.now() + timeoutMs;

  const checkUrl = async (value: string) => {
    try {
      return await validatedHttpsUrl(value, resolve);
    } catch (error) {
      if (error instanceof UnsafeOutboundUrlError && options.onUnsafeUrl) {
        throw options.onUnsafeUrl(error);
      }
      throw error;
    }
  };

  let { url, address, family } = await checkUrl(initialUrl);
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    const remainingMs = Math.max(1, deadline - Date.now());
    const timeoutSignal = AbortSignal.timeout(remainingMs);
    const signal = options.init?.signal
      ? AbortSignal.any([options.init.signal, timeoutSignal])
      : timeoutSignal;
    const hopInit: RequestInit = { ...options.init, redirect: "manual", signal };
    const response = options.fetcher
      ? await options.fetcher(url, hopInit)
      : await fetchValidatedHttps(url, address, family, hopInit, maxBytes);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || redirect === maxRedirects) {
        throw new Error(options.tooManyRedirectsMessage ?? "Too many redirects");
      }
      ({ url, address, family } = await checkUrl(new URL(location, url).toString()));
      continue;
    }
    return { response, url };
  }
  throw new Error(options.tooManyRedirectsMessage ?? "Too many redirects");
}

export async function fetchSafeHttps(
  value: string,
  init: RequestInit,
  resolve: AddressResolver = dnsLookup,
): Promise<{ response: Response; url: URL }> {
  const { url, address, family } = await validatedHttpsUrl(value, resolve);
  return { response: await fetchValidatedHttps(url, address, family, init), url };
}
