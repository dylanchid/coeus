import { useEffect, useMemo, useRef, useState } from "react";
import { formatKeywordRules, parseKeywordRules, rankStories } from "@/lib/feeds/ranking";
import type { SourceDef, SourceFeed, UserPrefs } from "@/lib/types";
import type { SettingsChange } from "./SettingsControls";

const RANKING_TEMPLATES: Array<{ id: string; label: string; rules: string[] }> = [
  {
    id: "deep-technical",
    label: "Deep technical",
    rules: ["architecture +5", "benchmark +4", "postmortem +6", '"deep dive" +5'],
  },
  {
    id: "mute-hype",
    label: "Mute hype",
    rules: ["crypto -6", "sponsored -8", "rumor -4", '"you won\'t believe" -8'],
  },
  {
    id: "open-source",
    label: "Open source",
    rules: ['"open source" +5', "linux +4", "release +3", "RFC +4"],
  },
];

const SAMPLE_STORIES: Array<{
  id: string;
  title: string;
  summary: string;
  hoursAgo: number;
  points: number;
  comments: number;
}> = [
  {
    id: "sample-1",
    title: "Postmortem: zero-downtime Postgres migration and architecture notes",
    summary: "A deep dive into logical replication, cutover benchmarks, and rollback safety.",
    hoursAgo: 2,
    points: 180,
    comments: 42,
  },
  {
    id: "sample-2",
    title: "Open source Linux 6.14 release candidate benchmarks",
    summary: "Scheduler improvements and filesystem throughput numbers across workloads.",
    hoursAgo: 4,
    points: 95,
    comments: 19,
  },
  {
    id: "sample-3",
    title: "Sponsored: Why this crypto token rumor is trending",
    summary: "You won't believe what analysts say about this week's market rally.",
    hoursAgo: 1,
    points: 240,
    comments: 88,
  },
  {
    id: "sample-4",
    title: "Draft RFC for local-first sync over HTTP",
    summary: "Comparing conflict resolution strategies for offline-capable web apps.",
    hoursAgo: 6,
    points: 64,
    comments: 15,
  },
];

function buildSampleFeeds(orderedSources: SourceDef[]): SourceFeed[] {
  const now = Date.now();
  return SAMPLE_STORIES.map((sample, index) => {
    const source = orderedSources[index % Math.max(1, orderedSources.length)];
    const sourceId = source?.id ?? `sample-${index + 1}`;
    const sourceName = source?.name ?? `Sample ${index + 1}`;
    const topic = source?.topic ?? "tech";
    return {
      id: sourceId,
      name: sourceName,
      topic,
      articles: [
        {
          id: sample.id,
          sourceId,
          title: sample.title,
          url: `https://example.com/${sample.id}`,
          summary: sample.summary,
          author: "",
          publishedAt: new Date(now - sample.hoursAgo * 3600_000).toISOString(),
          ageLabel: `${sample.hoursAgo}h`,
          engagement: { points: sample.points, comments: sample.comments },
        },
      ],
    };
  });
}

export function RankingControls({ prefs, orderedSources, onChange }: {
  prefs: UserPrefs;
  orderedSources: SourceDef[];
  onChange: SettingsChange;
}) {
  const [rulesText, setRulesText] = useState(() => formatKeywordRules(prefs.keywordRules));
  const [testerOpen, setTesterOpen] = useState(false);
  const parseTimeout = useRef<number | null>(null);
  const knownSourceIds = useMemo(
    () => new Set(orderedSources.map((source) => source.id)),
    [orderedSources]
  );
  const parsedRules = useMemo(
    () => parseKeywordRules(rulesText, knownSourceIds),
    [rulesText, knownSourceIds]
  );
  const nonemptyLineCount = rulesText.split(/\r?\n/).filter((line) => line.trim()).length;
  const validRuleCount = parsedRules.length;

  const formattedPrefsRules = useMemo(
    () => formatKeywordRules(prefs.keywordRules),
    [prefs.keywordRules]
  );

  useEffect(() => {
    if (parseTimeout.current === null && formatKeywordRules(parsedRules) !== formattedPrefsRules) {
      setRulesText(formattedPrefsRules);
    }
  }, [formattedPrefsRules, parsedRules]);

  useEffect(() => {
    return () => {
      if (parseTimeout.current !== null) window.clearTimeout(parseTimeout.current);
    };
  }, []);

  const commitRulesText = (text: string) => {
    if (parseTimeout.current !== null) {
      window.clearTimeout(parseTimeout.current);
      parseTimeout.current = null;
    }
    onChange({ keywordRules: parseKeywordRules(text, knownSourceIds) });
  };

  const applyTemplate = (rules: string[]) => {
    const existing = new Set(
      rulesText
        .split(/\r?\n/)
        .map((line) => line.trim().toLowerCase())
        .filter(Boolean)
    );
    const additions = rules.filter((line) => !existing.has(line.toLowerCase()));
    if (!additions.length) return;
    const nextText = [rulesText.trim(), ...additions].filter(Boolean).join("\n");
    setRulesText(nextText);
    commitRulesText(nextText);
  };

  const sampleRanked = useMemo(() => {
    if (!testerOpen) return [];
    return rankStories(buildSampleFeeds(orderedSources), parsedRules, prefs.sourceWeights);
  }, [testerOpen, orderedSources, parsedRules, prefs.sourceWeights]);

  const updateSourceWeight = (sourceId: string, weight: number) => {
    const sourceWeights = { ...prefs.sourceWeights };
    if (weight === 1) delete sourceWeights[sourceId];
    else sourceWeights[sourceId] = weight;
    onChange({ sourceWeights });
  };

  return (
    <section className="settings-section">
      <h3>Ranking</h3>
      <div className="ranking-templates" role="group" aria-label="Rule templates">
        <span className="ranking-templates-label">Templates:</span>
        {RANKING_TEMPLATES.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            className="ranking-template-btn"
            onClick={() => applyTemplate(tpl.rules)}
          >
            + {tpl.label}
          </button>
        ))}
      </div>
      <label className="settings-ranking-rules">
        <span>Keyword rules</span>
        <textarea
          value={rulesText}
          rows={5}
          spellCheck={false}
          placeholder={'AI +5\n"local-first" +8\ncrypto -4\n@hn Rust +3'}
          onChange={(event) => {
            const text = event.target.value;
            setRulesText(text);
            if (parseTimeout.current !== null) window.clearTimeout(parseTimeout.current);
            parseTimeout.current = window.setTimeout(() => {
              parseTimeout.current = null;
              onChange({ keywordRules: parseKeywordRules(text, knownSourceIds) });
            }, 180);
          }}
          onBlur={() => commitRulesText(rulesText)}
        />
      </label>
      <p className="settings-note">
        One rule per line. Weights run from −10 to +10. Prefix with a source ID,
        such as <code>@hn AI +5</code>, to scope a rule.
        {nonemptyLineCount > validRuleCount
          ? ` ${nonemptyLineCount - validRuleCount} invalid ${nonemptyLineCount - validRuleCount === 1 ? "line is" : "lines are"} ignored.`
          : ` ${validRuleCount} ${validRuleCount === 1 ? "rule" : "rules"} active.`}
      </p>
      <p className="settings-actions">
        <button type="button" disabled={!prefs.keywordRules.length} onClick={() => {
          setRulesText("");
          commitRulesText("");
        }}>Clear keyword rules</button>
        {" · "}
        <button type="button" disabled={!Object.keys(prefs.sourceWeights).length} onClick={() => onChange({ sourceWeights: {} })}>
          Reset source weights
        </button>
        {" · "}
        <button
          type="button"
          aria-expanded={testerOpen}
          onClick={() => setTesterOpen((open) => !open)}
        >
          {testerOpen ? "Hide live tester" : "Live tester"}
        </button>
      </p>
      {testerOpen ? (
        <div className="ranking-tester" aria-label="Live ranking tester">
          <p className="ranking-tester-note">
            Previewing {sampleRanked.length} sample stories with your current rules and weights:
          </p>
          <ol className="ranking-tester-list">
            {sampleRanked.map((story) => (
              <li key={story.key}>
                <strong>Score {story.score}</strong> · <span>{story.sourceName}</span> — {story.article.title}
                <div className="ranking-tester-reasons">
                  {story.reasons.map((r, i) => (
                    <span key={`${r.label}:${i}`}>
                      {i ? " · " : ""}
                      {r.label} {r.points > 0 ? "+" : ""}{r.points}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <ul className="settings-source-weights">
        {orderedSources.map((source) => {
          const weight = prefs.sourceWeights[source.id] ?? 1;
          return (
            <li key={source.id}>
              <label>
                <span>{source.name} <code>@{source.id}</code></span>
                <input type="range" min="0.5" max="1.5" step="0.25" value={weight}
                  onChange={(event) => updateSourceWeight(source.id, Number(event.target.value))} />
                <output>{weight.toFixed(2)}×</output>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
