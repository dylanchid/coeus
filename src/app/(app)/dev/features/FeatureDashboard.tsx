'use client';

import { useEffect, useMemo, useState } from 'react';
import type { DashboardData } from '@/lib/verification/dashboard.server';
import type { StoredResult } from '@/lib/verification/storeTypes';
import type { Feature, Primitive, RegistryEntry, Screen, WorkflowStep } from '@/lib/verification/types';
import styles from './features.module.css';

type Entry = DashboardData['entries'][number];
type HealthStatus = Entry['health'];
type Proposal = DashboardData['proposals'][number];
type TabName = 'Workflows' | 'Screens' | 'Features & primitives' | 'Beads queue';
type ViewportFilter = 'both' | 'desktop' | 'mobile';
type HealthFilter = 'all' | HealthStatus;
type CrawlScope = 'all' | 'workflows' | 'screens' | 'desktop' | 'mobile';
type ThemeMode = 'system' | 'light' | 'dark';

const TABS: TabName[] = ['Workflows', 'Screens', 'Features & primitives', 'Beads queue'];
const LIFECYCLES = ['all', 'live', 'in_progress', 'proposed', 'frozen'] as const;
const HEALTH_OPTIONS: { id: HealthFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'broken', label: 'Broken' },
  { id: 'degraded', label: 'Degraded' },
  { id: 'verified', label: 'Verified' },
  { id: 'untested', label: 'Untested' },
  { id: 'frozen', label: 'Frozen' },
];
const PROPOSALS_PAGE_SIZE = 40;
const STATUS_RANK: Record<string, number> = { broken: 0, degraded: 1, skipped: 2, untested: 2, verified: 3 };

interface ProposalGroup {
  key: string;
  kind: string;
  message: string;
  selector: string;
  priority: number;
  totalOccurrences: number;
  proposals: Proposal[];
}

function formatTime(iso: string | undefined): string {
  if (!iso) return 'No completed runs';
  return iso.replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
}

function parseFingerprint(proposal: Proposal): { kind: string; message: string; selector: string } {
  try {
    const parsed = JSON.parse(proposal.fingerprint) as unknown[];
    if (Array.isArray(parsed) && parsed.length >= 3) {
      return {
        kind: String(parsed[1] ?? 'other'),
        message: String(parsed[2] ?? proposal.proposedTitle),
        selector: String(parsed[3] ?? ''),
      };
    }
  } catch {
    /* Non-tuple fingerprint fallback. */
  }
  return {
    kind: proposal.proposedTitle.split(': ').pop() ?? 'other',
    message: proposal.proposedTitle,
    selector: '',
  };
}

function groupScreensBySurface(screens: Screen[]): [string, Screen[]][] {
  const map = new Map<string, Screen[]>();
  for (const screen of screens) {
    const group = screen.surface || 'other';
    const list = map.get(group) ?? [];
    list.push(screen);
    map.set(group, list);
  }
  return [...map.entries()];
}

function entryMatches(
  entry: RegistryEntry,
  resolved: Entry | undefined,
  lifecycle: string,
  healthFilter: HealthFilter,
  query: string,
  extra = '',
): boolean {
  if (lifecycle !== 'all' && entry.lifecycle !== lifecycle) return false;
  if (healthFilter !== 'all' && (resolved?.health ?? 'untested') !== healthFilter) return false;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return `${entry.title} ${entry.id} ${entry.owningFiles.join(' ')} ${extra}`.toLowerCase().includes(needle);
}

export function FeatureDashboard({ initialData }: { initialData: DashboardData & { crawling?: boolean } }) {
  const [data, setData] = useState(initialData);
  const [tab, setTab] = useState<TabName>('Workflows');
  const [viewport, setViewport] = useState<ViewportFilter>('both');
  const [lifecycle, setLifecycle] = useState<string>('all');
  const [healthFilter, setHealthFilter] = useState<HealthFilter>('all');
  const [query, setQuery] = useState('');
  const [selectedScreenId, setSelectedScreenId] = useState<string>('all');
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string>('all');
  const [selectedSurface, setSelectedSurface] = useState<string>('all');
  const [proposalMode, setProposalMode] = useState<'grouped' | 'individual'>('grouped');
  const [proposalStatus, setProposalStatus] = useState<'pending' | 'approved' | 'dismissed' | 'all'>('pending');
  const [proposalKind, setProposalKind] = useState<string>('all');
  const [proposalLimit, setProposalLimit] = useState(PROPOSALS_PAGE_SIZE);
  const [crawlScope, setCrawlScope] = useState<CrawlScope>('all');
  const [crawling, setCrawling] = useState<boolean>(Boolean(initialData.crawling));
  const [crawlLines, setCrawlLines] = useState<string[]>([]);
  const [compareRunId, setCompareRunId] = useState<string>('');
  const [compareResults, setCompareResults] = useState<StoredResult[] | null>(null);
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ entry: Entry; view: 'desktop' | 'mobile' } | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const viewports: ('desktop' | 'mobile')[] = viewport === 'both' ? ['desktop', 'mobile'] : [viewport];

  const entryMap = useMemo(() => new Map(data.entries.map((entry) => [entry.id, entry])), [data.entries]);
  const getEntry = (id: string): Entry | undefined => entryMap.get(id);

  const featureMap = useMemo(() => new Map(data.registry.features.map((f) => [f.id, f])), [data.registry.features]);
  const primitiveMap = useMemo(() => new Map(data.registry.primitives.map((p) => [p.id, p])), [data.registry.primitives]);
  const stepMap = useMemo(
    () => new Map(data.registry.workflows.flatMap((w) => w.steps).map((s) => [s.id, s])),
    [data.registry.workflows],
  );
  const screenByStateId = useMemo(() => {
    const map = new Map<string, Screen>();
    for (const screen of data.registry.screens) {
      map.set(screen.id, screen);
      for (const state of screen.states) map.set(state.id, screen);
    }
    return map;
  }, [data.registry.screens]);

  const compareBaselineMap = useMemo(() => {
    if (!compareResults) return null;
    const map = new Map<string, string>();
    for (const row of compareResults) {
      const current = map.get(row.targetId);
      if (!current || (STATUS_RANK[row.status] ?? 2) < (STATUS_RANK[current] ?? 2)) {
        map.set(row.targetId, row.status);
      }
    }
    return map;
  }, [compareResults]);

  const kpiCounts = useMemo(() => {
    const leafEntries = [
      ...data.registry.screens.flatMap((screen) => screen.states),
      ...data.registry.workflows.flatMap((workflow) => workflow.steps),
      ...data.registry.features,
      ...data.registry.primitives,
    ];
    const counts: Record<HealthStatus, number> = { verified: 0, degraded: 0, broken: 0, untested: 0, frozen: 0 };
    for (const item of leafEntries) counts[entryMap.get(item.id)?.health ?? 'untested'] += 1;
    return counts;
  }, [data.registry, entryMap]);

  const pendingProposalsCount = useMemo(
    () => data.proposals.filter((p) => p.status === 'pending').length,
    [data.proposals],
  );

  const proposalKinds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const proposal of data.proposals) {
      if (proposalStatus !== 'all' && proposal.status !== proposalStatus) continue;
      const { kind } = parseFingerprint(proposal);
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [data.proposals, proposalStatus]);

  const filteredProposals = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return data.proposals.filter((proposal) => {
      if (proposalStatus !== 'all' && proposal.status !== proposalStatus) return false;
      const { kind } = parseFingerprint(proposal);
      if (proposalKind !== 'all' && kind !== proposalKind) return false;
      if (!needle) return true;
      return `${proposal.proposedTitle} ${proposal.targetId} ${proposal.diagnosticsMd}`.toLowerCase().includes(needle);
    });
  }, [data.proposals, proposalStatus, proposalKind, query]);

  const proposalGroups = useMemo(() => {
    const map = new Map<string, ProposalGroup>();
    for (const proposal of filteredProposals) {
      const { kind, message, selector } = parseFingerprint(proposal);
      const key = `${kind}\0${message}\0${selector}`;
      const existing = map.get(key);
      if (existing) {
        existing.proposals.push(proposal);
        existing.totalOccurrences += proposal.occurrences;
        existing.priority = Math.min(existing.priority, proposal.proposedPriority);
      } else {
        map.set(key, {
          key,
          kind,
          message,
          selector,
          priority: proposal.proposedPriority,
          totalOccurrences: proposal.occurrences,
          proposals: [proposal],
        });
      }
    }
    return [...map.values()].sort(
      (a, b) => b.proposals.length - a.proposals.length || b.totalOccurrences - a.totalOccurrences,
    );
  }, [filteredProposals]);

  const filteredWorkflows = useMemo(
    () =>
      data.registry.workflows.filter((workflow) => {
        if (selectedWorkflowId !== 'all' && workflow.id !== selectedWorkflowId) return false;
        const wfMatch = entryMatches(workflow, getEntry(workflow.id), lifecycle, healthFilter, query);
        const stepMatch = workflow.steps.some((step) =>
          entryMatches(step, getEntry(step.id), lifecycle, healthFilter, query),
        );
        return wfMatch || stepMatch;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.registry.workflows, selectedWorkflowId, lifecycle, healthFilter, query, entryMap],
  );

  const filteredScreens = useMemo(
    () =>
      data.registry.screens.filter((screen) => {
        if (selectedScreenId !== 'all' && screen.id !== selectedScreenId) return false;
        const routeText = screen.routes.join(' ');
        const screenMatch = entryMatches(screen, getEntry(screen.id), lifecycle, healthFilter, query, routeText);
        const stateMatch = screen.states.some((state) =>
          entryMatches(state, getEntry(state.id), lifecycle, healthFilter, query, routeText),
        );
        return screenMatch || stateMatch;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.registry.screens, selectedScreenId, lifecycle, healthFilter, query, entryMap],
  );

  const featureSurfaces = useMemo(() => {
    const surfaces = new Set<string>();
    for (const feature of data.registry.features) surfaces.add(feature.surface);
    surfaces.add('primitives');
    return [...surfaces];
  }, [data.registry.features]);

  const filteredCapabilities = useMemo(() => {
    const all = [
      ...data.registry.features.map((f) => ({ item: f, group: f.surface })),
      ...data.registry.primitives.map((p) => ({ item: p, group: 'primitives' })),
    ];
    return all.filter(({ item, group }) => {
      if (selectedSurface !== 'all' && group !== selectedSurface) return false;
      return entryMatches(item, getEntry(item.id), lifecycle, healthFilter, query, group);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.registry.features, data.registry.primitives, selectedSurface, lifecycle, healthFilter, query, entryMap]);

  const lightboxGallery = useMemo(() => {
    if (!lightbox) return [];
    const ids =
      tab === 'Workflows'
        ? filteredWorkflows.flatMap((w) => w.steps.map((s) => s.id))
        : filteredScreens.flatMap((s) => s.states.map((st) => st.id));
    return ids
      .map((id) => getEntry(id))
      .filter((entry): entry is Entry =>
        Boolean(entry?.latest.some((r) => r.viewport === lightbox.view && r.snapshotPath)),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightbox, tab, filteredWorkflows, filteredScreens, entryMap]);

  useEffect(() => {
    if (!lightbox && !inspectedId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (lightbox) setLightbox(null);
        else if (inspectedId) setInspectedId(null);
        return;
      }
      if (lightbox && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && lightboxGallery.length > 1) {
        const index = lightboxGallery.findIndex((e) => e.id === lightbox.entry.id);
        if (index === -1) return;
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        const next = lightboxGallery[(index + delta + lightboxGallery.length) % lightboxGallery.length];
        if (next) setLightbox({ entry: next, view: lightbox.view });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox, inspectedId, lightboxGallery]);

  useEffect(() => {
    if (!crawling) return;
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch('/api/dev/features/crawl/log');
        if (!response.ok) return;
        const payload = (await response.json()) as { crawling: boolean; lines: string[] };
        setCrawlLines(payload.lines);
        if (!payload.crawling) {
          setCrawling(false);
          const refreshed = await fetch('/api/dev/features/data');
          if (refreshed.ok) {
            setData(await refreshed.json());
            setNotice('Crawl completed and results refreshed.');
          }
        }
      } catch {
        /* Ignore transient poll errors while server compiles. */
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [crawling]);

  async function refresh() {
    const response = await fetch('/api/dev/features/data');
    if (!response.ok) throw Error('Could not refresh verification data');
    const next = (await response.json()) as DashboardData & { crawling?: boolean };
    setData(next);
    setCrawling(Boolean(next.crawling));
  }

  async function startCrawl() {
    setBusy(true);
    setNotice('');
    setCrawlLines([]);
    const payload =
      crawlScope === 'workflows' || crawlScope === 'screens'
        ? { only: crawlScope }
        : crawlScope === 'desktop' || crawlScope === 'mobile'
          ? { viewport: crawlScope }
          : {};
    try {
      const response = await fetch('/api/dev/features/crawl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw Error(result.error ?? 'Could not start crawl');
      setCrawling(true);
      setNotice('Crawl running — streaming live progress.');
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function postAction(path: string, body?: unknown, successMessage = 'Proposal updated.') {
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch('/api/dev/features/' + path, {
        method: 'POST',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const result = (await response.json()) as { error?: string; dismissed?: number };
      if (!response.ok) throw Error(result.error ?? 'Action failed');
      setNotice(
        typeof result.dismissed === 'number'
          ? `Dismissed ${result.dismissed} proposal(s).`
          : successMessage,
      );
      await refresh();
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function selectCompareRun(runId: string) {
    setCompareRunId(runId);
    if (!runId) {
      setCompareResults(null);
      return;
    }
    try {
      const response = await fetch(`/api/dev/features/runs/${encodeURIComponent(runId)}`);
      if (!response.ok) throw Error('Could not load comparison run');
      const payload = (await response.json()) as { results: StoredResult[] };
      setCompareResults(payload.results);
    } catch (error) {
      setNotice(String(error));
      setCompareResults(null);
    }
  }

  function jumpToTarget(id: string) {
    if (data.registry.screens.some((s) => s.id === id)) {
      setTab('Screens');
      setSelectedScreenId(id);
      setInspectedId(id);
      return;
    }
    const parentScreen = screenByStateId.get(id);
    if (parentScreen) {
      setTab('Screens');
      setSelectedScreenId(parentScreen.id);
      setInspectedId(id);
      return;
    }
    if (data.registry.workflows.some((w) => w.id === id) || stepMap.has(id)) {
      const wf = data.registry.workflows.find((w) => w.id === id || w.steps.some((s) => s.id === id));
      setTab('Workflows');
      if (wf) setSelectedWorkflowId(wf.id);
      setInspectedId(id);
      return;
    }
    setTab('Features & primitives');
    setInspectedId(id);
  }

  function switchTheme(next: ThemeMode) {
    setTheme(next);
    document.documentElement.dataset.theme = next;
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`Copied ${label}.`);
    } catch {
      setNotice(`Clipboard unavailable for ${label}.`);
    }
  }

  function renderDelta(entry: Entry | undefined) {
    if (!compareBaselineMap || !entry) return null;
    const prev = compareBaselineMap.get(entry.id);
    if (!prev) return <span className={styles.deltaPill}>new vs baseline</span>;
    const now = entry.health;
    if (prev === now) return null;
    const delta = (STATUS_RANK[now] ?? 2) < (STATUS_RANK[prev] ?? 2) ? 'regressed' : 'improved';
    return (
      <span className={styles.deltaPill} data-delta={delta}>
        {delta} (was {prev})
      </span>
    );
  }

  function renderBadge(entry: Entry | undefined) {
    const health = entry?.health ?? 'untested';
    return (
      <span className={styles.badge} data-health={health}>
        <span className={styles.dot} data-health={health} aria-hidden="true" />
        {health}
        {entry?.codeStale ? ' · code stale' : ''}
        {entry?.figmaStale ? ' · Figma stale' : ''}
      </span>
    );
  }

  function renderCaptures(entry: Entry | undefined, title: string) {
    return (
      <div className={`${styles.captures} ${viewports.length === 1 ? styles.capturesSingle : ''}`}>
        {viewports.map((view) => {
          const result = entry?.latest.find((r) => r.viewport === view);
          const status = result?.status ?? 'untested';
          const snapshotUrl = result?.snapshotPath
            ? `/api/dev/features/snapshot?path=${encodeURIComponent(result.snapshotPath)}`
            : null;
          return (
            <figure key={view} className={styles.captureFrame}>
              <figcaption className={styles.captureCaption}>
                <span>{view === 'desktop' ? '1440×900' : '375×812'}</span>
                <span>{status}</span>
              </figcaption>
              {snapshotUrl && entry ? (
                <button
                  type="button"
                  className={`${styles.captureBtn} ${view === 'mobile' ? styles.captureBtnMobile : ''}`}
                  aria-label={`Zoom ${title} (${view})`}
                  onClick={() => setLightbox({ entry, view })}
                >
                  {/* Local captures stream from a guarded dev endpoint and should not enter the image optimizer cache. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img loading="lazy" src={snapshotUrl} alt={`${title} at ${view} viewport`} />
                </button>
              ) : (
                <p className={styles.captureEmpty}>
                  {result?.status === 'skipped' ? result.assertionSummary : 'No capture yet'}
                </p>
              )}
            </figure>
          );
        })}
      </div>
    );
  }

  const inspectedEntry = inspectedId ? getEntry(inspectedId) : undefined;
  const inspectedFeature: Feature | undefined = inspectedId ? featureMap.get(inspectedId) : undefined;
  const inspectedPrimitive: Primitive | undefined = inspectedId ? primitiveMap.get(inspectedId) : undefined;
  const inspectedStep: WorkflowStep | undefined = inspectedId ? stepMap.get(inspectedId) : undefined;
  const screenGroups = useMemo(() => groupScreensBySurface(data.registry.screens), [data.registry.screens]);
  const latestRun = data.runs[0];

  const tabCounts: Record<TabName, number> = {
    Workflows: data.registry.workflows.length,
    Screens: data.registry.screens.length,
    'Features & primitives': data.registry.features.length + data.registry.primitives.length,
    'Beads queue': pendingProposalsCount,
  };

  return (
    <div className={styles.shell}>
      <header className={styles.topbar}>
        <div className={styles.topbarInner}>
          <div className={styles.headerRow}>
            <div className={styles.brandBlock}>
              <div className={styles.breadcrumb}>
                <span className={styles.brandDot} aria-hidden="true" />
                <span>Coeus / Local Verification</span>
              </div>
              <div className={styles.titleRow}>
                <h1>Product verification</h1>
                <span className={styles.metaCounts}>
                  {data.registry.screens.length} screens · {data.registry.workflows.length} workflows ·{' '}
                  {data.registry.features.length} features · {data.registry.primitives.length} primitives
                </span>
              </div>
            </div>

            <div className={styles.headerActions}>
              <label>
                <span className="sr-only">Theme</span>
                <select
                  aria-label="Theme"
                  className={styles.headerSelect}
                  value={theme}
                  onChange={(e) => switchTheme(e.target.value as ThemeMode)}
                >
                  <option value="system">Theme: System</option>
                  <option value="light">Theme: Light</option>
                  <option value="dark">Theme: Dark</option>
                </select>
              </label>

              {data.runs.length > 1 ? (
                <select
                  aria-label="Compare against run"
                  className={styles.headerSelect}
                  value={compareRunId}
                  onChange={(e) => void selectCompareRun(e.target.value)}
                >
                  <option value="">Compare run: Latest only</option>
                  {data.runs.slice(1, 20).map((run) => (
                    <option key={run.id} value={run.id}>
                      vs {run.source} · {run.gitSha.slice(0, 7)} · {formatTime(run.startedAt)}
                    </option>
                  ))}
                </select>
              ) : (
                <span className={styles.runChip} title={latestRun?.gitSha ?? 'No baseline'}>
                  {latestRun ? `${latestRun.source} · ${formatTime(latestRun.startedAt)}` : 'No completed runs'}
                </span>
              )}

              <div className={styles.crawlGroup}>
                <select
                  aria-label="Crawl scope"
                  className={styles.headerSelect}
                  value={crawlScope}
                  onChange={(e) => setCrawlScope(e.target.value as CrawlScope)}
                >
                  <option value="all">Full crawl</option>
                  <option value="workflows">Workflows only</option>
                  <option value="screens">Screens only</option>
                  <option value="desktop">Desktop 1440px</option>
                  <option value="mobile">Mobile 375px</option>
                </select>
                <button
                  type="button"
                  className={styles.btnPrimary}
                  disabled={busy || crawling}
                  onClick={() => void startCrawl()}
                >
                  {crawling ? 'Crawling…' : busy ? 'Working…' : 'Run crawl'}
                </button>
              </div>

              <button
                type="button"
                className={styles.btnSecondary}
                disabled={busy}
                onClick={() => void refresh().catch((error) => setNotice(String(error)))}
              >
                Refresh
              </button>
            </div>
          </div>

          <div className={styles.tabBarRow}>
            <nav className={styles.tabBar} aria-label="Verification views">
              {TABS.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={styles.tabButton}
                  aria-label={name}
                  aria-pressed={tab === name}
                  onClick={() => setTab(name)}
                >
                  <span>{name}</span>
                  <span className={styles.tabCount}>{tabCounts[name]}</span>
                </button>
              ))}
            </nav>
            {notice ? (
              <p className={styles.statusToast} role="status">
                {notice}
              </p>
            ) : null}
          </div>
        </div>
      </header>

      <div className={styles.mobileFilterBar}>
        <button
          type="button"
          className={styles.btnSecondary}
          aria-expanded={mobileSidebarOpen}
          onClick={() => setMobileSidebarOpen((open) => !open)}
        >
          {mobileSidebarOpen ? 'Hide filters & navigation' : 'Filters & navigation'}
        </button>
      </div>

      <div className={`${styles.workspace} ${inspectedEntry ? styles.workspaceWithInspector : ''}`}>
        {/* —— Left Sidebar —— */}
        <aside
          className={`${styles.sidebar} ${mobileSidebarOpen ? styles.sidebarOpen : ''}`}
          aria-label="Filters and navigation"
        >
          <div className={styles.sidebarSection}>
            <label htmlFor="vf-search" className={styles.sidebarLabel}>
              Search
            </label>
            <div className={styles.searchWrap}>
              <input
                id="vf-search"
                className={styles.searchInput}
                placeholder="Title, id, route, file…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query ? (
                <button
                  type="button"
                  className={styles.clearBtn}
                  aria-label="Clear search"
                  onClick={() => setQuery('')}
                >
                  ×
                </button>
              ) : null}
            </div>
          </div>

          <div className={styles.sidebarSection}>
            <span className={styles.sidebarLabel}>Viewport</span>
            <div className={styles.segmented} role="group" aria-label="Viewport filter">
              {(
                [
                  ['both', 'Both'],
                  ['desktop', '1440px'],
                  ['mobile', '375px'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={styles.segmentedBtn}
                  aria-pressed={viewport === id}
                  onClick={() => setViewport(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {tab !== 'Beads queue' ? (
            <>
              <div className={styles.sidebarSection}>
                <span className={styles.sidebarLabel}>Health</span>
                <div className={styles.pillList}>
                  {HEALTH_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={styles.filterPill}
                      aria-pressed={healthFilter === opt.id}
                      onClick={() => setHealthFilter(opt.id)}
                    >
                      {opt.id !== 'all' ? (
                        <span className={styles.dot} data-health={opt.id} aria-hidden="true" />
                      ) : null}
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.sidebarSection}>
                <label htmlFor="vf-lifecycle" className={styles.sidebarLabel}>
                  Lifecycle
                </label>
                <select
                  id="vf-lifecycle"
                  className={styles.selectInput}
                  value={lifecycle}
                  onChange={(e) => setLifecycle(e.target.value)}
                >
                  {LIFECYCLES.map((value) => (
                    <option key={value} value={value}>
                      {value === 'all' ? 'All lifecycles' : value}
                    </option>
                  ))}
                </select>
              </div>
            </>
          ) : null}

          {tab === 'Workflows' ? (
            <div className={styles.sidebarSection}>
              <span className={styles.sidebarLabel}>Workflows</span>
              <div className={styles.navList}>
                <button
                  type="button"
                  className={styles.navItem}
                  aria-current={selectedWorkflowId === 'all'}
                  onClick={() => setSelectedWorkflowId('all')}
                >
                  <span className={styles.navItemTitle}>All workflows</span>
                  <span className={styles.mono}>{data.registry.workflows.length}</span>
                </button>
                {data.registry.workflows.map((wf) => {
                  const health = getEntry(wf.id)?.health ?? 'untested';
                  return (
                    <button
                      key={wf.id}
                      type="button"
                      className={styles.navItem}
                      aria-current={selectedWorkflowId === wf.id}
                      onClick={() => setSelectedWorkflowId(wf.id)}
                    >
                      <span className={styles.navItemLeft}>
                        <span className={styles.dot} data-health={health} aria-hidden="true" />
                        <span className={styles.navItemTitle}>{wf.title}</span>
                      </span>
                      <span className={styles.mono}>{wf.steps.length}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {tab === 'Screens' ? (
            <div className={styles.sidebarSection}>
              <span className={styles.sidebarLabel}>Screens</span>
              <div className={styles.navList}>
                <button
                  type="button"
                  className={styles.navItem}
                  aria-current={selectedScreenId === 'all'}
                  onClick={() => setSelectedScreenId('all')}
                >
                  <span className={styles.navItemTitle}>All screens</span>
                  <span className={styles.mono}>{data.registry.screens.length}</span>
                </button>
                {screenGroups.map(([surface, screens]) => (
                  <div key={surface}>
                    <p className={styles.navGroupTitle}>{surface}</p>
                    {screens.map((screen) => {
                      const health = getEntry(screen.id)?.health ?? 'untested';
                      return (
                        <button
                          key={screen.id}
                          type="button"
                          className={styles.navItem}
                          aria-current={selectedScreenId === screen.id}
                          onClick={() => setSelectedScreenId(screen.id)}
                        >
                          <span className={styles.navItemLeft}>
                            <span className={styles.dot} data-health={health} aria-hidden="true" />
                            <span className={styles.navItemTitle}>{screen.title}</span>
                          </span>
                          <span className={styles.mono}>{screen.states.length}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {tab === 'Features & primitives' ? (
            <div className={styles.sidebarSection}>
              <span className={styles.sidebarLabel}>Surfaces</span>
              <div className={styles.navList}>
                <button
                  type="button"
                  className={styles.navItem}
                  aria-current={selectedSurface === 'all'}
                  onClick={() => setSelectedSurface('all')}
                >
                  <span className={styles.navItemTitle}>All surfaces</span>
                </button>
                {featureSurfaces.map((surface) => (
                  <button
                    key={surface}
                    type="button"
                    className={styles.navItem}
                    aria-current={selectedSurface === surface}
                    onClick={() => setSelectedSurface(surface)}
                  >
                    <span className={styles.navItemTitle}>{surface}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {tab === 'Beads queue' ? (
            <>
              <div className={styles.sidebarSection}>
                <span className={styles.sidebarLabel}>Proposal status</span>
                <div className={styles.pillList}>
                  {(['pending', 'approved', 'dismissed', 'all'] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      className={styles.filterPill}
                      aria-pressed={proposalStatus === status}
                      onClick={() => {
                        setProposalStatus(status);
                        setProposalLimit(PROPOSALS_PAGE_SIZE);
                      }}
                    >
                      {status}
                    </button>
                  ))}
                </div>
              </div>
              <div className={styles.sidebarSection}>
                <span className={styles.sidebarLabel}>Diagnostic kind</span>
                <div className={styles.navList}>
                  <button
                    type="button"
                    className={styles.navItem}
                    aria-current={proposalKind === 'all'}
                    onClick={() => setProposalKind('all')}
                  >
                    <span className={styles.navItemTitle}>All kinds</span>
                  </button>
                  {proposalKinds.map(([kind, count]) => (
                    <button
                      key={kind}
                      type="button"
                      className={styles.navItem}
                      aria-current={proposalKind === kind}
                      onClick={() => {
                        setProposalKind(kind);
                        setProposalLimit(PROPOSALS_PAGE_SIZE);
                      }}
                    >
                      <span className={styles.navItemTitle}>{kind}</span>
                      <span className={styles.mono}>{count}</span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : null}
        </aside>

        {/* —— Main Canvas —— */}
        <div className={styles.canvas}>
          {crawling || crawlLines.length > 0 ? (
            <section className={styles.crawlBanner} aria-label="Crawl progress">
              <div className={styles.crawlBannerHead}>
                <strong className={styles.mono}>
                  {crawling ? 'Crawl in progress…' : 'Last crawl log'} ({crawlLines.length} lines)
                </strong>
                {crawlLines.length > 0 ? (
                  <span className={styles.cardId}>{crawlLines[crawlLines.length - 1]}</span>
                ) : null}
              </div>
              {crawlLines.length > 0 ? (
                <details>
                  <summary>Stream output</summary>
                  <pre className={styles.preBlock}>{crawlLines.join('\n')}</pre>
                </details>
              ) : null}
            </section>
          ) : null}

          <section className={styles.kpiGrid} aria-label="Health summary">
            {(
              [
                ['verified', 'Verified'],
                ['degraded', 'Degraded'],
                ['broken', 'Broken'],
                ['untested', 'Untested'],
                ['frozen', 'Frozen'],
              ] as const
            ).map(([status, label]) => (
              <button
                key={status}
                type="button"
                className={styles.kpiCard}
                aria-pressed={healthFilter === status}
                onClick={() => setHealthFilter(healthFilter === status ? 'all' : status)}
              >
                <span className={styles.kpiLabel}>
                  <span className={styles.dot} data-health={status} aria-hidden="true" />
                  {label}
                </span>
                <span className={styles.kpiValue}>{kpiCounts[status]}</span>
              </button>
            ))}
          </section>

          {tab === 'Workflows' ? (
            filteredWorkflows.length ? (
              filteredWorkflows.map((workflow) => (
                <section key={workflow.id} className={styles.sectionBlock}>
                  <div className={styles.sectionHeader}>
                    <div>
                      <h2>{workflow.title}</h2>
                      <p className={styles.sectionSub}>
                        {workflow.execution === 'cataloged'
                          ? 'Cataloged; executable browser journey pending.'
                          : 'Executed end-to-end at Desktop 1440×900 and Mobile 375×812.'}
                      </p>
                    </div>
                    <div className={styles.pillList}>
                      {renderDelta(getEntry(workflow.id))}
                      {renderBadge(getEntry(workflow.id))}
                    </div>
                  </div>
                  {workflow.steps.length ? (
                    <div className={styles.cardGrid}>
                      {workflow.steps.map((step, index) => {
                        const entry = getEntry(step.id);
                        const diagCount = entry?.events.length ?? 0;
                        return (
                          <article
                            key={step.id}
                            className={`${styles.card} ${inspectedId === step.id ? styles.cardSelected : ''}`}
                          >
                            <div className={styles.cardHead}>
                              <div className={styles.cardTitleGroup}>
                                <span className={styles.stepKicker}>STEP {String(index + 1).padStart(2, '0')}</span>
                                <button
                                  type="button"
                                  className={styles.cardTitleBtn}
                                  onClick={() => setInspectedId(step.id)}
                                >
                                  {step.title}
                                </button>
                                <span className={styles.cardId}>{step.id}</span>
                              </div>
                              <div className={styles.pillList}>
                                {renderDelta(entry)}
                                {renderBadge(entry)}
                              </div>
                            </div>
                            {renderCaptures(entry, step.title)}
                            <div className={styles.cardFoot}>
                              <span>{diagCount} {diagCount === 1 ? 'finding' : 'findings'}</span>
                              <button
                                type="button"
                                className={styles.inspectLink}
                                onClick={() => setInspectedId(step.id)}
                              >
                                Inspect →
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <p className={styles.emptyState}>Cataloged workflow — no executable steps registered yet.</p>
                  )}
                </section>
              ))
            ) : (
              <p className={styles.emptyState}>No workflows match the current filters.</p>
            )
          ) : null}

          {tab === 'Screens' ? (
            filteredScreens.length ? (
              filteredScreens.map((screen) => {
                const visibleStates = screen.states.filter(
                  (state) =>
                    entryMatches(state, getEntry(state.id), lifecycle, healthFilter, query, screen.routes.join(' ')) ||
                    entryMatches(screen, getEntry(screen.id), lifecycle, healthFilter, query, screen.routes.join(' ')),
                );
                return (
                  <section key={screen.id} className={styles.sectionBlock}>
                    <div className={styles.sectionHeader}>
                      <div>
                        <h2>{screen.title}</h2>
                        <div className={styles.routeRow}>
                          {screen.routes.map((r) => (
                            <span key={r} className={styles.routeChip}>{r}</span>
                          ))}
                          <span className={styles.routeChip}>{screen.lifecycle}</span>
                          <span className={styles.routeChip}>{screen.kind}</span>
                        </div>
                      </div>
                      <div className={styles.pillList}>
                        {renderDelta(getEntry(screen.id))}
                        {renderBadge(getEntry(screen.id))}
                      </div>
                    </div>

                    <div className={styles.cardGrid}>
                      {visibleStates.map((state) => {
                        const entry = getEntry(state.id);
                        const diagCount = entry?.events.length ?? 0;
                        return (
                          <article
                            key={state.id}
                            className={`${styles.card} ${inspectedId === state.id ? styles.cardSelected : ''}`}
                          >
                            <div className={styles.cardHead}>
                              <div className={styles.cardTitleGroup}>
                                <button
                                  type="button"
                                  className={styles.cardTitleBtn}
                                  onClick={() => setInspectedId(state.id)}
                                >
                                  {state.title}
                                </button>
                                <span className={styles.cardId}>{state.id}</span>
                              </div>
                              <div className={styles.pillList}>
                                {renderDelta(entry)}
                                {renderBadge(entry)}
                              </div>
                            </div>
                            {renderCaptures(entry, `${screen.title} · ${state.title}`)}
                            <div className={styles.cardFoot}>
                              <span>
                                {state.authMode} · {diagCount} {diagCount === 1 ? 'finding' : 'findings'}
                              </span>
                              <button
                                type="button"
                                className={styles.inspectLink}
                                onClick={() => setInspectedId(state.id)}
                              >
                                Inspect →
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </section>
                );
              })
            ) : (
              <p className={styles.emptyState}>No screens match the current filters.</p>
            )
          ) : null}

          {tab === 'Features & primitives' ? (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Capability</th>
                    <th>Surface</th>
                    <th>Health</th>
                    <th>History</th>
                    <th>Findings</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCapabilities.map(({ item, group }) => {
                    const entry = getEntry(item.id);
                    const isSelected = inspectedId === item.id;
                    return (
                      <tr
                        key={item.id}
                        className={`${styles.tableRow} ${isSelected ? styles.tableRowSelected : ''}`}
                        onClick={() => setInspectedId(item.id)}
                      >
                        <td>
                          <strong>{item.title}</strong>
                          <div className={styles.cardId}>{item.id}</div>
                        </td>
                        <td>
                          <span className={styles.routeChip}>{group}</span>
                        </td>
                        <td>
                          <div className={styles.pillList}>
                            {renderDelta(entry)}
                            {renderBadge(entry)}
                          </div>
                        </td>
                        <td>
                          <div className={styles.sparkline} aria-label="Recent run history">
                            {(entry?.history ?? []).slice(0, 12).map((r) => (
                              <span
                                key={`${r.runId}-${r.viewport}`}
                                className={styles.sparkBar}
                                data-status={r.status}
                                title={`${r.viewport} · ${r.status}`}
                              />
                            ))}
                            {!entry?.history.length ? <span className={styles.cardId}>—</span> : null}
                          </div>
                        </td>
                        <td className={styles.mono}>{entry?.events.length ?? 0}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!filteredCapabilities.length ? (
                <p className={styles.emptyState}>No capabilities match the current filters.</p>
              ) : null}
            </div>
          ) : null}

          {tab === 'Beads queue' ? (
            <section className={styles.sectionBlock}>
              <div className={styles.sectionHeader}>
                <div>
                  <h2>Staged Beads proposals</h2>
                  <p className={styles.sectionSub}>
                    {proposalMode === 'grouped'
                      ? `${proposalGroups.length} unique finding groups across ${filteredProposals.length} proposals.`
                      : `Showing ${Math.min(proposalLimit, filteredProposals.length)} of ${filteredProposals.length} proposals.`}{' '}
                    Approval runs <code className={styles.mono}>bd create</code>; dismissal suppresses recurring fingerprints.
                  </p>
                </div>
                <div className={styles.queueToolbar}>
                  <button
                    type="button"
                    className={styles.filterPill}
                    aria-pressed={proposalMode === 'grouped'}
                    onClick={() => {
                      setProposalMode('grouped');
                      setProposalLimit(PROPOSALS_PAGE_SIZE);
                    }}
                  >
                    Grouped ({proposalGroups.length})
                  </button>
                  <button
                    type="button"
                    className={styles.filterPill}
                    aria-pressed={proposalMode === 'individual'}
                    onClick={() => {
                      setProposalMode('individual');
                      setProposalLimit(PROPOSALS_PAGE_SIZE);
                    }}
                  >
                    Individual ({filteredProposals.length})
                  </button>
                </div>
              </div>

              {!filteredProposals.length ? (
                <p className={styles.emptyState}>No proposals match the current filters.</p>
              ) : proposalMode === 'grouped' ? (
                <div className={styles.proposalList}>
                  {proposalGroups.slice(0, proposalLimit).map((group) => {
                    const rep = group.proposals[0]!;
                    const pendingIds = group.proposals.filter((p) => p.status === 'pending').map((p) => p.id);
                    return (
                      <article key={group.key} className={styles.proposalCard}>
                        <div className={styles.proposalTop}>
                          <div>
                            <h3>
                              <span className={styles.routeChip}>P{group.priority}</span>{' '}
                              {group.kind}: {group.message}
                            </h3>
                            <p className={styles.proposalMeta}>
                              {group.proposals.length} {group.proposals.length === 1 ? 'target' : 'targets'} ·{' '}
                              {group.totalOccurrences}× seen{group.selector ? ` · ${group.selector}` : ''}
                            </p>
                          </div>
                          {pendingIds.length ? (
                            <div className={styles.proposalActions}>
                              <button
                                type="button"
                                className={styles.btnPrimary}
                                disabled={busy}
                                onClick={() => void postAction(`proposals/${pendingIds[0]}/approve`)}
                              >
                                Approve representative → Bead
                              </button>
                              <button
                                type="button"
                                className={styles.btnDanger}
                                disabled={busy}
                                onClick={() =>
                                  void postAction('proposals/dismiss-batch', { ids: pendingIds })
                                }
                              >
                                Dismiss group ({pendingIds.length})
                              </button>
                            </div>
                          ) : rep.createdBeadId ? (
                            <span className={styles.routeChip}>Bead: {rep.createdBeadId}</span>
                          ) : null}
                        </div>
                        <details>
                          <summary>
                            Affected targets ({group.proposals.length}) & diagnostics
                          </summary>
                          <div className={styles.pillList}>
                            {group.proposals.map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                className={styles.crossLinkBtn}
                                onClick={() => jumpToTarget(p.targetId)}
                              >
                                {p.targetId} ({p.occurrences}×)
                              </button>
                            ))}
                          </div>
                          <pre className={styles.preBlock}>{rep.diagnosticsMd}</pre>
                        </details>
                      </article>
                    );
                  })}
                  {proposalGroups.length > proposalLimit ? (
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => setProposalLimit((current) => current + PROPOSALS_PAGE_SIZE)}
                    >
                      Show {Math.min(PROPOSALS_PAGE_SIZE, proposalGroups.length - proposalLimit)} more groups
                    </button>
                  ) : null}
                </div>
              ) : (
                <div className={styles.proposalList}>
                  {filteredProposals.slice(0, proposalLimit).map((proposal) => (
                    <article key={proposal.id} className={styles.proposalCard}>
                      <div className={styles.proposalTop}>
                        <div>
                          <h3>
                            <span className={styles.routeChip}>P{proposal.proposedPriority}</span>{' '}
                            {proposal.proposedTitle}
                          </h3>
                          <p className={styles.proposalMeta}>
                            #{proposal.id} · {proposal.status} · seen {proposal.occurrences}× · {proposal.targetId}
                          </p>
                        </div>
                        {proposal.status === 'pending' ? (
                          <div className={styles.proposalActions}>
                            <button
                              type="button"
                              className={styles.btnPrimary}
                              disabled={busy}
                              onClick={() => void postAction(`proposals/${proposal.id}/approve`)}
                            >
                              Approve → Create Bead
                            </button>
                            <button
                              type="button"
                              className={styles.btnDanger}
                              disabled={busy}
                              onClick={() => void postAction(`proposals/${proposal.id}/dismiss`)}
                            >
                              Dismiss
                            </button>
                          </div>
                        ) : proposal.createdBeadId ? (
                          <button
                            type="button"
                            className={styles.crossLinkBtn}
                            onClick={() => void copyText(`bd show ${proposal.createdBeadId}`, 'Bead command')}
                          >
                            Bead: {proposal.createdBeadId}
                          </button>
                        ) : null}
                      </div>
                      <details>
                        <summary>Diagnostics</summary>
                        <pre className={styles.preBlock}>{proposal.diagnosticsMd}</pre>
                      </details>
                    </article>
                  ))}
                  {filteredProposals.length > proposalLimit ? (
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => setProposalLimit((current) => current + PROPOSALS_PAGE_SIZE)}
                    >
                      Show {Math.min(PROPOSALS_PAGE_SIZE, filteredProposals.length - proposalLimit)} more proposals
                    </button>
                  ) : null}
                </div>
              )}
            </section>
          ) : null}
        </div>

        {/* —— Right Detail Inspector —— */}
        {inspectedEntry ? (
          <>
            <div
              className={styles.inspectorBackdrop}
              aria-hidden="true"
              onClick={() => setInspectedId(null)}
            />
            <aside className={styles.inspector} aria-label="Target inspector">
              <div className={styles.inspectorHead}>
                <div>
                  <h2>{inspectedEntry.title}</h2>
                  <span className={styles.cardId}>{inspectedEntry.id}</span>
                </div>
                <button
                  type="button"
                  className={styles.inspectLink}
                  aria-label="Close inspector"
                  onClick={() => setInspectedId(null)}
                >
                  Close
                </button>
              </div>

              <div className={styles.inspectorBlock}>
                <h3>Status & drift</h3>
                <div className={styles.pillList}>
                  {renderDelta(inspectedEntry)}
                  {renderBadge(inspectedEntry)}
                  <span className={styles.routeChip}>{inspectedEntry.lifecycle}</span>
                  <span className={styles.routeChip}>{inspectedEntry.scopePolicy}</span>
                  {inspectedEntry.figma?.url ? (
                    <a className={styles.routeChip} href={inspectedEntry.figma.url} target="_blank" rel="noreferrer">
                      Figma frame ↗
                    </a>
                  ) : null}
                  {inspectedEntry.figma?.nodeId ? (
                    <span className={styles.routeChip}>node {inspectedEntry.figma.nodeId}</span>
                  ) : null}
                </div>
              </div>

              {inspectedStep ? (
                <div className={styles.inspectorBlock}>
                  <h3>Workflow step</h3>
                  <p className={styles.diagMsg}>{inspectedStep.action}</p>
                  <div className={styles.pillList}>
                    <button
                      type="button"
                      className={styles.crossLinkBtn}
                      onClick={() => jumpToTarget(inspectedStep.stateId)}
                    >
                      Open screen state: {inspectedStep.stateId}
                    </button>
                  </div>
                  {inspectedStep.assertions.length ? (
                    <ul className={styles.fileList}>
                      {inspectedStep.assertions.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              {inspectedFeature ? (
                <>
                  {inspectedFeature.acceptanceCriteria.length ? (
                    <div className={styles.inspectorBlock}>
                      <h3>Acceptance criteria</h3>
                      <ul className={styles.fileList}>
                        {inspectedFeature.acceptanceCriteria.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {inspectedFeature.screenIds.length || inspectedFeature.workflowIds.length ? (
                    <div className={styles.inspectorBlock}>
                      <h3>Linked surfaces</h3>
                      <div className={styles.pillList}>
                        {[...inspectedFeature.screenIds, ...inspectedFeature.workflowIds].map((id) => (
                          <button
                            key={id}
                            type="button"
                            className={styles.crossLinkBtn}
                            onClick={() => jumpToTarget(id)}
                          >
                            {id}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {inspectedFeature.e2eSpecs.length || inspectedFeature.unitTests.length ? (
                    <div className={styles.inspectorBlock}>
                      <h3>Test coverage</h3>
                      <ul className={styles.fileList}>
                        {[...inspectedFeature.e2eSpecs, ...inspectedFeature.unitTests].map((spec) => (
                          <li key={spec}>{spec}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </>
              ) : null}

              {inspectedPrimitive ? (
                <div className={styles.inspectorBlock}>
                  <h3>Design-system contracts</h3>
                  <ul className={styles.fileList}>
                    {[
                      ...inspectedPrimitive.semanticTokens,
                      ...inspectedPrimitive.responsiveContracts,
                      ...inspectedPrimitive.accessibilityContracts,
                    ].map((contract) => (
                      <li key={contract}>{contract}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {inspectedEntry.owningFiles.length ? (
                <div className={styles.inspectorBlock}>
                  <h3>Owning files</h3>
                  <ul className={styles.fileList}>
                    {inspectedEntry.owningFiles.map((file) => (
                      <li key={file}>{file}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className={styles.inspectorBlock}>
                <h3>Latest results ({inspectedEntry.latest.length})</h3>
                {inspectedEntry.latest.map((result) => (
                  <div key={result.viewport} className={styles.diagItem}>
                    <div className={styles.crawlBannerHead}>
                      <span className={styles.mono}>
                        {result.viewport} · {result.status} · {result.durationMs}ms
                      </span>
                      {result.snapshotPath ? (
                        <button
                          type="button"
                          className={styles.crossLinkBtn}
                          onClick={() =>
                            void copyText(`.verification/snapshots/${result.snapshotPath}`, 'snapshot path')
                          }
                        >
                          Copy PNG path
                        </button>
                      ) : null}
                    </div>
                    <p className={styles.diagMsg}>{result.assertionSummary}</p>
                  </div>
                ))}
                {!inspectedEntry.latest.length ? <p className={styles.cardId}>No recorded runs yet.</p> : null}
              </div>

              {inspectedEntry.history.length ? (
                <div className={styles.inspectorBlock}>
                  <h3>Run history ({inspectedEntry.history.length})</h3>
                  <div className={styles.sparkline} aria-label="Entry run history">
                    {inspectedEntry.history.map((r) => (
                      <span
                        key={`${r.runId}-${r.viewport}`}
                        className={styles.sparkBar}
                        data-status={r.status}
                        title={`${r.viewport} · ${r.status} · ${r.runId}`}
                      />
                    ))}
                  </div>
                </div>
              ) : null}

              <div className={styles.inspectorBlock}>
                <h3>Diagnostics ({inspectedEntry.events.length})</h3>
                {inspectedEntry.events.slice(0, 30).map((event) => (
                  <div key={event.id} className={styles.diagItem}>
                    <span className={styles.diagKind}>
                      {event.kind} · {event.viewport}
                    </span>
                    <p className={styles.diagMsg}>{event.message}</p>
                    {event.selector ? <code className={styles.cardId}>{event.selector}</code> : null}
                  </div>
                ))}
                {inspectedEntry.events.length > 30 ? (
                  <p className={styles.cardId}>+{inspectedEntry.events.length - 30} additional findings</p>
                ) : null}
                {!inspectedEntry.events.length ? <p className={styles.cardId}>Zero diagnostics captured.</p> : null}
              </div>
            </aside>
          </>
        ) : null}
      </div>

      {/* —— Screenshot Lightbox —— */}
      {lightbox ? (
        <div
          className={styles.lightboxBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label={`${lightbox.entry.title} screenshot`}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setLightbox(null);
          }}
        >
          <div className={styles.lightboxDialog}>
            <div className={styles.lightboxHeader}>
              <div>
                <strong>{lightbox.entry.title}</strong>{' '}
                <span className={styles.cardId}>
                  ({lightbox.view === 'desktop' ? 'Desktop 1440×900' : 'Mobile 375×812'})
                </span>
              </div>
              <div className={styles.proposalActions}>
                {lightboxGallery.length > 1 ? (
                  <>
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => {
                        const idx = lightboxGallery.findIndex((e) => e.id === lightbox.entry.id);
                        const prev = lightboxGallery[(idx - 1 + lightboxGallery.length) % lightboxGallery.length];
                        if (prev) setLightbox({ entry: prev, view: lightbox.view });
                      }}
                    >
                      ← Prev
                    </button>
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => {
                        const idx = lightboxGallery.findIndex((e) => e.id === lightbox.entry.id);
                        const next = lightboxGallery[(idx + 1) % lightboxGallery.length];
                        if (next) setLightbox({ entry: next, view: lightbox.view });
                      }}
                    >
                      Next →
                    </button>
                  </>
                ) : null}
                {(['desktop', 'mobile'] as const).map((view) => {
                  const has = lightbox.entry.latest.some((r) => r.viewport === view && r.snapshotPath);
                  if (!has) return null;
                  return (
                    <button
                      key={view}
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => setLightbox({ entry: lightbox.entry, view })}
                    >
                      {view === 'desktop' ? 'Desktop 1440' : 'Mobile 375'}
                    </button>
                  );
                })}
                <button
                  type="button"
                  className={styles.btnPrimary}
                  onClick={() => setLightbox(null)}
                >
                  Close
                </button>
              </div>
            </div>
            <div className={styles.lightboxBody}>
              {(() => {
                const match = lightbox.entry.latest.find((r) => r.viewport === lightbox.view);
                if (!match?.snapshotPath) return <p>No capture available.</p>;
                return (
                  // Local captures stream from a guarded dev endpoint and should not enter the image optimizer cache.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/dev/features/snapshot?path=${encodeURIComponent(match.snapshotPath)}`}
                    alt={`${lightbox.entry.title} at ${lightbox.view} viewport`}
                  />
                );
              })()}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
