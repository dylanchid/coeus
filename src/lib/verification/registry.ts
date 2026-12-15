import type { Registry } from "./types.ts";

/** Validate references before a producer starts writing evidence against the taxonomy. */
export function validateRegistry(registry: Registry): string[] {
  const errors: string[] = [];
  if (registry.version !== 1) errors.push("Unsupported registry version");
  const entries = [...registry.screens, ...registry.screens.flatMap((s) => s.states),
    ...registry.workflows, ...registry.workflows.flatMap((w) => w.steps), ...registry.features, ...registry.primitives];
  const ids = new Set<string>();
  for (const entry of entries) {
    if (!entry.id || ids.has(entry.id)) errors.push(`Duplicate or empty id: ${entry.id}`);
    ids.add(entry.id);
    if (!["live", "in_progress", "proposed", "frozen"].includes(entry.lifecycle)) errors.push(`Invalid lifecycle: ${entry.id}`);
    if (!["keep", "fold", "frozen"].includes(entry.scopePolicy)) errors.push(`Invalid scope policy: ${entry.id}`);
    if (!entry.owningFiles.length) errors.push(`Missing owning files: ${entry.id}`);
    for (const file of entry.owningFiles) {
      if (file.startsWith("/") || file.split("/").includes("..")) errors.push(`Unsafe owning file: ${file}`);
    }
  }
  const screenIds = new Set(registry.screens.map((s) => s.id));
  const workflowIds = new Set(registry.workflows.map((w) => w.id));
  for (const item of [...registry.features, ...registry.workflows]) {
    for (const id of item.screenIds) if (!screenIds.has(id)) errors.push(`Unknown screen: ${id}`);
  }
  for (const feature of registry.features) {
    for (const id of feature.workflowIds) if (!workflowIds.has(id)) errors.push(`Unknown workflow: ${id}`);
    if (!feature.acceptanceCriteria.length) errors.push(`Missing acceptance criteria: ${feature.id}`);
  }
  for (const workflow of registry.workflows) {
    for (const step of workflow.steps) {
      const screen = registry.screens.find((s) => s.id === step.screenId);
      if (!screen?.states.some((s) => s.id === step.stateId)) errors.push(`Unknown step state: ${step.stateId}`);
      if (!workflow.screenIds.includes(step.screenId)) errors.push(`Step screen outside workflow: ${step.screenId}`);
    }
  }
  return errors;
}
