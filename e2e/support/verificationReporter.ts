import { stageRunProposals } from "../../src/lib/verification/proposals.server.ts";
import type { Reporter, TestCase, TestResult, FullResult } from '@playwright/test/reporter';
import { relative } from 'node:path';
import { SqliteVerificationStore } from '../../src/lib/verification/verificationStore.server';
import { loadRegistry, gitInfo } from '../../src/lib/verification/context.server';
import type { TelemetryInput } from '../../src/lib/verification/storeTypes';
export default class VerificationReporter implements Reporter {
  private store?: SqliteVerificationStore;
  private runId?: string;
  private registry = loadRegistry();
  onBegin() {
    this.store = new SqliteVerificationStore();
    this.runId = this.store.startRun({ source: 'playwright-e2e', ...gitInfo(), viewports: ['desktop','mobile'] });
  }
  onTestEnd(test: TestCase, result: TestResult) {
    if (!this.store || !this.runId) return;
    const spec = relative(process.cwd(), test.location.file);
    const events = result.attachments.filter((a) => a.name === 'verification-telemetry' && a.body)
      .flatMap((a) => JSON.parse(a.body!.toString()) as Omit<TelemetryInput,'targetId'|'viewport'>[]);
    for (const feature of this.registry.features.filter((feature) => feature.e2eSpecs.includes(spec))) {
      const targetId = feature.id;
      const failed = result.status === 'failed' || result.status === 'timedOut' || result.status === 'interrupted';
      // Keep individual tests distinct until onEnd; a passing test must not erase a sibling failure.
      this.evidence = this.evidence.filter((entry) => !(entry.testId === test.id && entry.targetId === targetId));
      const viewport = (test.parent.project()?.use.viewport?.width ?? 1440) <= 700 ? 'mobile' : 'desktop';
      this.evidence.push({ testId: test.id, viewport, targetId, failed, skipped: result.status === 'skipped', duration: result.duration, title: test.titlePath().join(' > '), events });
    }
  }
  private evidence: { testId: string; viewport: 'desktop'|'mobile'; targetId: string; failed: boolean; skipped: boolean; duration: number; title: string; events: Omit<TelemetryInput,'targetId'|'viewport'>[] }[] = [];
  onEnd(_result: FullResult) {
    void _result;
    if (!this.store || !this.runId) return;
    try {
      for (const feature of this.registry.features) for (const viewport of ['desktop','mobile'] as const) {
        const results = this.evidence.filter((r) => r.targetId === feature.id && r.viewport === viewport);
        if (!results.length) continue;
        const events = results.flatMap((r) => r.events);
        this.store.recordResult(this.runId, { targetId: feature.id, targetType: 'feature', viewport,
          status: results.every((r) => r.skipped) ? 'skipped' : results.some((r) => r.failed) || events.some((e) => e.kind === 'pageerror' || e.kind === 'http_5xx') ? 'broken' : events.length ? 'degraded' : 'verified',
          durationMs: results.reduce((sum,r) => sum+r.duration,0), assertionSummary: results.map((r) => `${r.failed ? 'FAIL' : r.skipped ? 'SKIP' : 'PASS'} ${r.title}`).join('\n') });
        for (const event of events) this.store.recordTelemetry(this.runId, { ...event, targetId: feature.id, viewport });
      }
      stageRunProposals(this.store, this.registry, this.runId);
      this.store.finishRun(this.runId);
    } finally { this.store.close(); }
  }
}
