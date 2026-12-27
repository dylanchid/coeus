import type { KeywordRule, SourceFeed } from "../types";

export type RankingReason = {
  label: string;
  points: number;
};

export type RankedStory = {
  key: string;
  article: SourceFeed["articles"][number];
  sourceId: string;
  sourceName: string;
  sourceTopic: string;
  sourceHomeUrl?: string;
  sourceIndex: number;
  articleIndex: number;
  score: number;
  reasons: RankingReason[];
  matchedTerms: string[];
};

const RULE_PATTERN = /^(?:@([\w-]+)\s+)?(?:"([^"]+)"|(.+?))\s+([+-](?:\d+(?:\.\d+)?|\.\d+))$/;

/** Parse one inspectable rule per line: `AI +5` or `@hn "local-first" +8`. */
export function parseKeywordRules(
  text: string,
  knownSourceIds?: ReadonlySet<string>
): KeywordRule[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line): KeywordRule[] => {
      const match = line.match(RULE_PATTERN);
      if (!match) return [];
      const sourceId = match[1];
      const term = (match[2] ?? match[3] ?? "").trim();
      const weight = Number(match[4]);
      if (
        !term ||
        !Number.isFinite(weight) ||
        weight === 0 ||
        (sourceId && knownSourceIds && !knownSourceIds.has(sourceId))
      ) {
        return [];
      }
      return [{
        term: term.slice(0, 80),
        weight: Math.max(-10, Math.min(10, weight)),
        ...(sourceId ? { sourceId } : {}),
      }];
    })
    .slice(0, 100);
}

export function formatKeywordRules(rules: KeywordRule[]): string {
  return rules
    .map((rule) => {
      const term = /\s/.test(rule.term) ? `"${rule.term.replaceAll('"', "")}"` : rule.term;
      const weight = `${rule.weight > 0 ? "+" : ""}${rule.weight}`;
      return `${rule.sourceId ? `@${rule.sourceId} ` : ""}${term} ${weight}`;
    })
    .join("\n");
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileTermRegex(term: string): RegExp | null {
  const trimmed = term.trim();
  const escaped = escapeRegExp(trimmed);
  if (!escaped) return null;
  const boundary = /^[\p{L}\p{N}_]+$/u.test(trimmed)
    ? `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`
    : escaped;
  return new RegExp(boundary, "iu");
}

function nonNegativeFinite(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function engagementSignal(story: RankedStory): number {
  const engagement = story.article.engagement;
  if (!engagement) return 0;
  return Math.log1p(nonNegativeFinite(engagement.points)) + 1.25 * Math.log1p(nonNegativeFinite(engagement.comments));
}

function recencyPoints(publishedAt: string | null, now: number): number {
  if (!publishedAt) return 0;
  const published = Date.parse(publishedAt);
  if (Number.isNaN(published)) return 0;
  const ageHours = Math.max(0, (now - published) / 3_600_000);
  return Math.round(20 * 2 ** (-ageHours / 24));
}

function flatten(sources: SourceFeed[]): RankedStory[] {
  return sources.flatMap((source, sourceIndex) =>
    source.error
      ? []
      : source.articles.map((article, articleIndex) => ({
          key: `${source.id}:${article.id}`,
          article,
          sourceId: source.id,
          sourceName: source.name,
          sourceTopic: source.topic,
          sourceHomeUrl: source.homeUrl,
          sourceIndex,
          articleIndex,
          score: 0,
          reasons: [],
          matchedTerms: [],
        }))
  );
}

interface CompiledRule {
  rule: KeywordRule;
  regex: RegExp;
}

function compileRules(rules: KeywordRule[]): CompiledRule[] {
  const compiled: CompiledRule[] = [];
  for (const rule of rules) {
    const regex = compileTermRegex(rule.term);
    if (regex) compiled.push({ rule, regex });
  }
  return compiled;
}

function baseScore(
  story: RankedStory,
  compiledRules: readonly CompiledRule[],
  sourceWeights: Record<string, number>,
  sourceEngagementMax: Map<string, number>,
  now: number
): RankedStory {
  const reasons: RankingReason[] = [];
  const matchedTerms: string[] = [];
  let keywordPoints = 0;

  for (const { rule, regex } of compiledRules) {
    if (rule.sourceId && rule.sourceId !== story.sourceId) continue;
    const titleMatch = regex.test(story.article.title);
    const summaryMatch = regex.test(story.article.summary);
    if (!titleMatch && !summaryMatch) continue;
    const points = Math.round(rule.weight * (titleMatch ? 4 : 2));
    keywordPoints += points;
    if (rule.weight > 0) matchedTerms.push(rule.term);
    reasons.push({ label: rule.term, points });
  }
  keywordPoints = clamp(keywordPoints, -45, 45);
  const keywordReasonsTotal = reasons.reduce((sum, reason) => sum + reason.points, 0);
  if (keywordReasonsTotal !== keywordPoints && reasons.length) {
    reasons.push({ label: "keyword cap", points: keywordPoints - keywordReasonsTotal });
  }

  const sourceWeight = sourceWeights[story.sourceId] ?? 1;
  const sourcePoints = Math.round((sourceWeight - 1) * 40);
  if (sourcePoints) reasons.push({ label: `${story.sourceName} preference`, points: sourcePoints });

  const recent = recencyPoints(story.article.publishedAt, now);
  if (recent) reasons.push({ label: "recent", points: recent });

  const signal = engagementSignal(story);
  const maxSignal = sourceEngagementMax.get(story.sourceId) ?? 0;
  const engagement = maxSignal > 0 ? Math.round((signal / maxSignal) * 10) : 0;
  if (engagement) reasons.push({ label: "engagement", points: engagement });

  return {
    ...story,
    score: keywordPoints + sourcePoints + recent + engagement,
    reasons,
    matchedTerms: [...new Set(matchedTerms)],
  };
}

/** Rank with transparent components, then greedily diversify nearby results in O(N * S). */
export function rankStories(
  sources: SourceFeed[],
  rules: KeywordRule[],
  sourceWeights: Record<string, number>,
  now = Date.now()
): RankedStory[] {
  const stories = flatten(sources);
  if (!stories.length) return [];

  const sourceEngagementMax = new Map<string, number>();
  for (const story of stories) {
    sourceEngagementMax.set(
      story.sourceId,
      Math.max(sourceEngagementMax.get(story.sourceId) ?? 0, engagementSignal(story))
    );
  }

  const compiledRules = compileRules(rules);
  type IndexedStory = { story: RankedStory; order: number };
  const buckets = new Map<string, IndexedStory[]>();
  for (let order = 0; order < stories.length; order += 1) {
    const scored = baseScore(stories[order]!, compiledRules, sourceWeights, sourceEngagementMax, now);
    let bucket = buckets.get(scored.sourceId);
    if (!bucket) {
      bucket = [];
      buckets.set(scored.sourceId, bucket);
    }
    bucket.push({ story: scored, order });
  }

  const activeBuckets: { items: IndexedStory[]; head: number }[] = [];
  for (const items of buckets.values()) {
    items.sort((a, b) => (b.story.score - a.story.score) || (a.order - b.order));
    activeBuckets.push({ items, head: 0 });
  }

  const chosen: RankedStory[] = [];
  const recentWindow: string[] = [];
  const recentCounts = new Map<string, number>();
  let lastSourceId: string | null = null;
  let lastTopic: string | null = null;

  while (chosen.length < stories.length) {
    let bestBucketIndex = 0;
    let bestScore = Number.NEGATIVE_INFINITY;
    let bestOrder = Number.POSITIVE_INFINITY;
    let bestPenalty = 0;

    for (let i = 0; i < activeBuckets.length; i += 1) {
      const bucket = activeBuckets[i]!;
      const entry = bucket.items[bucket.head]!;
      const candidate = entry.story;
      let penalty = 0;
      if (lastSourceId !== null) {
        if (lastSourceId === candidate.sourceId) penalty -= 5;
        else if (lastTopic === candidate.sourceTopic) penalty -= 2;
        penalty -= Math.min(6, (recentCounts.get(candidate.sourceId) ?? 0) * 2);
      }
      const adjusted = candidate.score + penalty;
      if (adjusted > bestScore || (adjusted === bestScore && entry.order < bestOrder)) {
        bestBucketIndex = i;
        bestScore = adjusted;
        bestOrder = entry.order;
        bestPenalty = penalty;
      }
    }

    const pickedBucket = activeBuckets[bestBucketIndex]!;
    const picked = pickedBucket.items[pickedBucket.head]!.story;
    pickedBucket.head += 1;
    if (pickedBucket.head >= pickedBucket.items.length) {
      const lastIdx = activeBuckets.length - 1;
      if (bestBucketIndex !== lastIdx) activeBuckets[bestBucketIndex] = activeBuckets[lastIdx]!;
      activeBuckets.pop();
    }

    chosen.push({
      ...picked,
      score: bestScore,
      reasons: bestPenalty
        ? [...picked.reasons, { label: "diversity", points: bestPenalty }]
        : picked.reasons,
    });

    lastSourceId = picked.sourceId;
    lastTopic = picked.sourceTopic;
    recentWindow.push(picked.sourceId);
    recentCounts.set(picked.sourceId, (recentCounts.get(picked.sourceId) ?? 0) + 1);
    if (recentWindow.length > 5) {
      const evicted = recentWindow.shift()!;
      const count = (recentCounts.get(evicted) ?? 1) - 1;
      if (count <= 0) recentCounts.delete(evicted);
      else recentCounts.set(evicted, count);
    }
  }
  return chosen;
}
