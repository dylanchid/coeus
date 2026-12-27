import type { ResolvedPasteLink } from "./pasteLinks";

export interface ObsidianFileInput {
  name: string;
  content: string;
}

export interface ObsidianImportResult {
  links: ResolvedPasteLink[];
  skipped: number;
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  return trimmed;
}

function parseFrontmatter(content: string): {
  fields: Record<string, string>;
  body: string;
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { fields: {}, body: content };
  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = unquoteYaml(line.slice(colon + 1));
    if (key && val) fields[key] = val;
  }
  return { fields, body: match[2] };
}

function isHttpUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || "Obsidian";
  } catch {
    return "Obsidian";
  }
}

function extractBodyLink(body: string): { url: string; linkText?: string } | null {
  const mdMatch = body.match(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/i);
  if (mdMatch && isHttpUrl(mdMatch[2])) {
    return { url: mdMatch[2], linkText: mdMatch[1].trim() };
  }
  const bareMatch = body.match(/https?:\/\/[^\s)>\]]+/i);
  if (bareMatch && isHttpUrl(bareMatch[0])) {
    return { url: bareMatch[0] };
  }
  return null;
}

function extractHeading(body: string): string | null {
  const match = body.match(/^#{1,3}\s+(.+)$/m);
  return match ? match[1].trim() : null;
}

function extractExcerpt(body: string): string {
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith("#") &&
        !line.startsWith("- ") &&
        !line.startsWith("* ")
    );
  const first = lines[0] ?? "";
  return first.replace(/^>\s*/, "").slice(0, 280);
}

/**
 * Parse one Obsidian markdown note into a Coeus archive link.
 * Notes without an http(s) URL in frontmatter or body return null.
 */
export function parseObsidianMarkdownNote(
  filename: string,
  content: string
): ResolvedPasteLink | null {
  const { fields, body } = parseFrontmatter(content);
  const fmUrl = fields.url ?? fields.link ?? fields.source_url ?? "";
  const bodyLink = isHttpUrl(fmUrl) ? { url: fmUrl } : extractBodyLink(body);
  if (!bodyLink) return null;

  const fallbackName = filename.replace(/\.(md|markdown)$/i, "").trim() || bodyLink.url;
  const title = (
    fields.title ||
    bodyLink.linkText ||
    extractHeading(body) ||
    fallbackName
  ).slice(0, 300);

  const sourceName = (
    fields.source ||
    fields.publication ||
    hostnameOf(bodyLink.url)
  ).slice(0, 120);

  const author = (fields.author ?? "").slice(0, 120);
  const excerpt = (
    fields.summary ||
    fields.excerpt ||
    fields.description ||
    extractExcerpt(body)
  ).slice(0, 280);

  return {
    url: bodyLink.url,
    title,
    sourceName,
    author,
    excerpt,
    ok: true,
  };
}

export function parseObsidianMarkdownFiles(
  files: ObsidianFileInput[]
): ObsidianImportResult {
  const links: ResolvedPasteLink[] = [];
  const seenUrls = new Set<string>();
  let skipped = 0;

  for (const file of files) {
    if (!/\.(md|markdown)$/i.test(file.name)) {
      skipped += 1;
      continue;
    }
    const parsed = parseObsidianMarkdownNote(file.name, file.content);
    if (!parsed) {
      skipped += 1;
      continue;
    }
    const key = parsed.url.toLowerCase();
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);
    links.push(parsed);
  }

  return { links, skipped };
}
