import { BoundedCache } from "../feeds/feedCache.ts";

export const PREVIEW_AGENT = "CoeusPreview";

export function isPreviewOptedOut(hostname: string, domains: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return domains.some((domain) => {
    const normalized = domain.trim().toLowerCase().replace(/^\./, "");
    return normalized && (host === normalized || host.endsWith(`.${normalized}`));
  });
}

type RobotsRule = { allow: boolean; path: string };
export type RobotsGroup = { agents: string[]; rules: RobotsRule[] };
export type RobotsPolicy = RobotsGroup[];
const PREVIEW_BLOCKING_DIRECTIVES = new Set(["none", "noindex", "noimageindex", "nosnippet", "noarchive", "no-preview"]);

export function parseRobotsPolicy(text: string): RobotsPolicy {
  const groups: RobotsGroup[] = [];
  let group: RobotsGroup | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    if (!line) { group = null; continue; }
    const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const field = match[1].toLowerCase();
    const value = match[2].trim();
    if (field === "user-agent") {
      if (!group || group.rules.length) {
        group = { agents: [], rules: [] };
        groups.push(group);
      }
      group.agents.push(value.toLowerCase());
    } else if ((field === "allow" || field === "disallow") && group && value) {
      group.rules.push({ allow: field === "allow", path: value });
    }
  }
  return groups;
}

function ruleMatches(path: string, rule: string): boolean {
  const anchored = rule.endsWith("$");
  const escaped = rule.slice(0, anchored ? -1 : undefined).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}${anchored ? "$" : ""}`).test(path);
}

/** Evaluates a pre-parsed robots policy for a specific URL and user-agent. */
export function robotsPolicyAllowsUrl(groups: RobotsPolicy, url: URL, userAgent = PREVIEW_AGENT): boolean {
  const target = `${url.pathname}${url.search}`;
  const agent = userAgent.toLowerCase();
  const exact = groups.filter((group) => group.agents.includes(agent));
  const wildcard = groups.filter((group) => group.agents.includes("*"));
  const applicable = exact.length ? exact : wildcard;
  const matches = applicable.flatMap((group) => group.rules).filter((rule) => ruleMatches(target, rule.path));
  if (!matches.length) return true;
  matches.sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow));
  return matches[0].allow;
}

/** Implements the Allow/Disallow precedence needed for CoeusPreview robots compliance. */
export function robotsAllowsUrl(robotsText: string, url: URL, userAgent = PREVIEW_AGENT): boolean {
  return robotsPolicyAllowsUrl(parseRobotsPolicy(robotsText), url, userAgent);
}

export type CachedRobotsEntry = {
  checkedAt: number;
  ttlMs: number;
  policy: RobotsPolicy | "allow-all" | "deny-all";
};

/**
 * Per-origin cache of parsed robots.txt rules so one origin fetch serves all
 * paths on that host while evaluating Allow/Disallow rules per URL path.
 */
export class RobotsPolicyCache {
  private readonly cache = new BoundedCache<string, CachedRobotsEntry>(300);
  private readonly ttlMs: number;
  private readonly failureTtlMs: number;

  constructor(ttlMs = 60 * 60 * 1_000, failureTtlMs = 60 * 1_000) {
    this.ttlMs = ttlMs;
    this.failureTtlMs = failureTtlMs;
  }

  async allows(url: URL, fetchRobots: (url: URL) => Promise<Response>, now = Date.now()): Promise<boolean> {
    const cached = this.cache.get(url.origin);
    if (cached && now - cached.checkedAt < cached.ttlMs) {
      return this.evaluate(cached.policy, url);
    }
    try {
      const response = await fetchRobots(url);
      if (response.status === 404) {
        this.cache.set(url.origin, { checkedAt: now, ttlMs: this.ttlMs, policy: "allow-all" });
        return true;
      }
      if (response.ok) {
        const policy = parseRobotsPolicy(await response.text());
        this.cache.set(url.origin, { checkedAt: now, ttlMs: this.ttlMs, policy });
        return robotsPolicyAllowsUrl(policy, url);
      }
    } catch {
      // Fail closed briefly on transient errors without locking out the origin for 1h.
    }
    this.cache.set(url.origin, { checkedAt: now, ttlMs: this.failureTtlMs, policy: "deny-all" });
    return false;
  }

  private evaluate(policy: CachedRobotsEntry["policy"], url: URL): boolean {
    if (policy === "allow-all") return true;
    if (policy === "deny-all") return false;
    return robotsPolicyAllowsUrl(policy, url);
  }
}

function xRobotsTagDisallowsPreview(value: string): boolean {
  let scope: "all" | "preview" | "other" = "all";

  for (const rawPart of value.split(",")) {
    const part = rawPart.trim();
    if (!part) continue;
    const scoped = /^([a-z][a-z0-9_-]*)\s*:\s*(.*)$/i.exec(part);
    if (scoped) {
      scope = scoped[1].toLowerCase() === PREVIEW_AGENT.toLowerCase() ? "preview" : "other";
    }
    const directives = (scoped?.[2] ?? part).trim().split(/\s+/);
    if (scope !== "other" && directives.some((directive) => PREVIEW_BLOCKING_DIRECTIVES.has(directive.toLowerCase()))) {
      return true;
    }
  }
  return false;
}

/** Honors explicit page-level instructions in addition to robots.txt. */
export function pageDisallowsPreview(html: string, headers: Headers): boolean {
  const meta = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .filter((match) => /(?:name|http-equiv)\s*=\s*["']?(?:robots|coeus-preview)["']?(?:\s|>|\/)/i.test(match[0]))
    .map((match) => /content\s*=\s*["']([^"']*)["']/i.exec(match[0])?.[1] ?? "")
    .join(",");
  return xRobotsTagDisallowsPreview(headers.get("x-robots-tag") ?? "")
    || [...meta.split(/[,\s]+/)].some((directive) => PREVIEW_BLOCKING_DIRECTIVES.has(directive.toLowerCase()));
}

function structuredDataDeclaresPaidAccess(html: string): boolean {
  const values: unknown[] = [];
  for (const match of html.matchAll(/<script\b(?=[^>]*\btype\s*=\s*(?:["']application\/ld\+json["']|application\/ld\+json(?:\s|>|\/)))[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    try {
      values.push(JSON.parse(match[1]));
    } catch {
      // Invalid JSON-LD is not a reliable declaration of restricted access.
    }
  }

  const visit = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(visit);
    if (!value || typeof value !== "object") return false;
    return Object.entries(value).some(([key, nested]) => (
      key.toLowerCase() === "isaccessibleforfree" ? nested === false : visit(nested)
    ));
  };
  return values.some(visit);
}

/** Conservative detection for common publisher-declared access restrictions. */
export function pageAppearsAccessRestricted(html: string, headers: Headers): boolean {
  if (headers.has("www-authenticate")) return true;
  const declaresPaidMetaData = /<meta\b(?=[^>]*\bitemprop\s*=\s*["']?isAccessibleForFree["']?(?:\s|>|\/))(?=[^>]*\bcontent\s*=\s*["']?(?:false|0)["']?(?:\s|>|\/))[^>]*>/i.test(html);
  return structuredDataDeclaresPaidAccess(html)
    || declaresPaidMetaData
    || /(?:paywall|content[_-]?tier)["']?\s*[:=]\s*["']?(?:premium|paid|subscriber)/i.test(html);
}
