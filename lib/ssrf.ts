import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { env } from "./env";

/**
 * Outbound target guard for replay and forwarding (docs/SECURITY.md §3).
 *
 * Hookwell's primary job is delivering to services on the operator's own
 * network, so private targets are permitted by default. Operators running a
 * shared or exposed instance set FORWARD_ALLOW_PRIVATE=false, which turns this
 * into a strict deny-list of loopback, RFC1918, link-local, carrier-grade NAT
 * and cloud metadata addresses — re-checked on every redirect hop.
 */

export interface TargetCheck {
  ok: boolean;
  reason?: string;
}

const BLOCKED_HOSTNAMES = new Set(["localhost", "metadata.google.internal"]);
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

function ipv4ToInt(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

const IPV4_BLOCKS: Array<[cidrBase: string, prefix: number, label: string]> = [
  ["0.0.0.0", 8, "this-network"],
  ["10.0.0.0", 8, "private (RFC1918)"],
  ["100.64.0.0", 10, "carrier-grade NAT"],
  ["127.0.0.0", 8, "loopback"],
  ["169.254.0.0", 16, "link-local / cloud metadata"],
  ["172.16.0.0", 12, "private (RFC1918)"],
  ["192.0.0.0", 24, "IETF protocol assignments"],
  ["192.168.0.0", 16, "private (RFC1918)"],
  ["198.18.0.0", 15, "benchmarking"],
  ["224.0.0.0", 4, "multicast"],
  ["240.0.0.0", 4, "reserved"],
];

function classifyIPv4(address: string): string | null {
  const value = ipv4ToInt(address);
  if (value === null) return null;
  for (const [base, prefix, label] of IPV4_BLOCKS) {
    const baseValue = ipv4ToInt(base);
    if (baseValue === null) continue;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    if ((value & mask) === (baseValue & mask)) return label;
  }
  return null;
}

function classifyIPv6(address: string): string | null {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, "");

  // IPv4-mapped (::ffff:10.0.0.1) and IPv4-compatible forms tunnel straight
  // through to the v4 ranges, so classify the embedded address.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped?.[1]) return classifyIPv4(mapped[1]);

  if (normalized === "::1") return "loopback";
  if (normalized === "::") return "unspecified";
  if (/^f[cd][0-9a-f]{2}:/.test(normalized)) return "unique local";
  if (/^fe[89ab][0-9a-f]:/.test(normalized)) return "link-local";
  return null;
}

/** Classify a literal IP address; returns a human label when blocked. */
export function classifyAddress(address: string): string | null {
  const version = isIP(address);
  if (version === 4) return classifyIPv4(address);
  if (version === 6) return classifyIPv6(address);
  return null;
}

function hostnameIsBlocked(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  return BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Validate a replay/forward target.
 *
 * @param rawUrl absolute target URL
 * @param allowPrivate override the configured policy (used by tests and by the
 *                     redirect follower, which must reuse the same decision)
 */
export async function checkTarget(
  rawUrl: string,
  allowPrivate: boolean = env.FORWARD_ALLOW_PRIVATE,
): Promise<TargetCheck> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "target must be an absolute URL" };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: `unsupported scheme "${url.protocol}" — use http or https` };
  }

  if (url.username || url.password) {
    return { ok: false, reason: "credentials in the target URL are not allowed" };
  }

  if (allowPrivate) return { ok: true };

  const hostname = url.hostname.replace(/^\[|\]$/g, "");

  if (hostnameIsBlocked(hostname)) {
    return { ok: false, reason: `host "${url.hostname}" resolves inside the private network` };
  }

  if (isIP(hostname)) {
    const label = classifyAddress(hostname);
    return label
      ? { ok: false, reason: `target address is ${label} and private targets are disabled` }
      : { ok: true };
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(hostname, { all: true });
  } catch {
    return { ok: false, reason: `could not resolve host "${url.hostname}"` };
  }

  for (const { address } of addresses) {
    const label = classifyAddress(address);
    if (label) {
      return {
        ok: false,
        reason: `host "${url.hostname}" resolves to a ${label} address and private targets are disabled`,
      };
    }
  }

  return { ok: true };
}
