import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

type Mode = "all" | "lint" | "types" | "test";

interface Options {
  base?: string;
  head?: string;
  only: Mode;
  dryRun: boolean;
}

const ZERO_SHA_RE = /^0+$/;
const LINTABLE_RE = /\.(?:ts|tsx|mts|mjs|cjs|js)$/;
const TYPECHECK_TRIGGER_RE =
  /(?:^tsconfig\.json$|^package(?:-lock)?\.json$|\.(?:ts|tsx|mts|d\.ts)$)/;
const TEST_FILE_RE = /\.test\.(?:mjs|ts|tsx)$/;

function parseArgs(argv: string[]): Options {
  const opts: Options = { only: "all", dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base") {
      opts.base = argv[++i];
    } else if (arg === "--head") {
      opts.head = argv[++i];
    } else if (arg === "--only") {
      const val = argv[++i];
      if (val !== "all" && val !== "lint" && val !== "types" && val !== "test") {
        throw new Error(`Invalid --only value "${val ?? ""}". Expected all|lint|types|test.`);
      }
      opts.only = val;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--") {
      continue;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function gitLines(args: string[]): string[] {
  const out = execFileSync("git", args, { encoding: "utf8" });
  return out
    .split("\0")
    .map((s) => s.trim())
    .filter(Boolean);
}

function commitExists(ref: string): boolean {
  const res = spawnSync("git", ["cat-file", "-e", `${ref}^{commit}`], { stdio: "ignore" });
  return res.status === 0;
}

function resolveChangedFiles(opts: Options): string[] {
  if (opts.base) {
    const head = opts.head ?? "HEAD";
    let base = opts.base;
    if (ZERO_SHA_RE.test(base) || !commitExists(base)) {
      // Initial branch push or force-push where previous SHA is missing locally:
      // compare against origin/main when available, otherwise HEAD~1.
      if (commitExists("origin/main")) {
        base = execFileSync("git", ["merge-base", "origin/main", head], {
          encoding: "utf8",
        }).trim();
      } else if (commitExists(`${head}~1`)) {
        base = `${head}~1`;
      } else {
        return [];
      }
    }
    if (base === head) return [];
    return Array.from(new Set(gitLines(["diff", "--name-only", "-z", base, head]))).sort();
  }

  // Working tree mode: staged + unstaged vs HEAD, plus untracked files.
  const tracked = commitExists("HEAD")
    ? gitLines(["diff", "--name-only", "-z", "HEAD"])
    : gitLines(["diff", "--name-only", "-z", "--cached"]);
  const untracked = gitLines(["ls-files", "--others", "--exclude-standard", "-z"]);
  return Array.from(new Set([...tracked, ...untracked])).sort();
}

function walkTests(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = path.posix.join(dir.split(path.sep).join("/"), entry.name);
    if (entry.isDirectory()) {
      walkTests(rel, acc);
    } else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) {
      acc.push(rel);
    }
  }
  return acc;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripModuleExt(filename: string): { fullStem: string; baseStem: string } {
  const noExt = filename.replace(/\.(?:test\.)?(?:ts|tsx|mts|mjs|cjs|js)$/, "");
  const baseStem = noExt.replace(/\.server$/, "");
  return { fullStem: noExt, baseStem };
}

function selectAffectedTests(changedFiles: string[]): {
  runFullSuite: boolean;
  unitTests: string[];
  uiTests: string[];
} {
  if (changedFiles.some((f) => f === "package.json" || f === "package-lock.json")) {
    return { runFullSuite: true, unitTests: [], uiTests: [] };
  }

  const srcChanges = changedFiles.filter(
    (f) => f.startsWith("src/") && LINTABLE_RE.test(f),
  );
  if (srcChanges.length === 0) {
    return { runFullSuite: false, unitTests: [], uiTests: [] };
  }

  const allTests = walkTests("src");
  const testContents = new Map<string, string>();
  for (const testPath of allTests) {
    testContents.set(testPath, fs.readFileSync(testPath, "utf8"));
  }

  const matched = new Set<string>();

  for (const file of srcChanges) {
    if (TEST_FILE_RE.test(file)) {
      if (fs.existsSync(file)) matched.add(file);
      continue;
    }

    const dir = path.posix.dirname(file);
    const { fullStem, baseStem } = stripModuleExt(path.posix.basename(file));
    const lowerBase = baseStem.toLowerCase();

    // 1. Co-located tests in the same folder (handles PascalCase -> camelCase like AddSourceForm -> addSourceForm.test.tsx)
    for (const testPath of allTests) {
      if (path.posix.dirname(testPath) !== dir) continue;
      const testStem = stripModuleExt(path.posix.basename(testPath)).baseStem.toLowerCase();
      if (testStem === lowerBase) {
        matched.add(testPath);
      }
    }

    // 2. Any test across src/ that directly imports this module stem
    const stems = Array.from(new Set([fullStem, baseStem]));
    const importPatterns = stems.map(
      (stem) =>
        new RegExp(
          `(?:from\\s+|import\\s*\\(\\s*)["'][^"']*\\/${escapeRegExp(stem)}(?:\\.(?:ts|tsx|mjs|js))?["']`,
        ),
    );
    for (const [testPath, content] of testContents) {
      if (matched.has(testPath)) continue;
      if (importPatterns.some((re) => re.test(content))) {
        matched.add(testPath);
      }
    }
  }

  const sorted = Array.from(matched).sort();
  return {
    runFullSuite: false,
    unitTests: sorted.filter((f) => f.endsWith(".test.mjs") || f.endsWith(".test.ts")),
    uiTests: sorted.filter((f) => f.endsWith(".test.tsx")),
  };
}

function runStep(label: string, cmd: string, args: string[], dryRun: boolean): void {
  console.log(`\n▸ ${label}: ${cmd} ${args.join(" ")}`);
  if (dryRun) return;
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const changed = resolveChangedFiles(opts);

  if (changed.length === 0) {
    console.log(
      opts.base
        ? "check-changed: 0 changed files in range — nothing to run."
        : "check-changed: working tree clean (0 uncommitted files). Pass --base HEAD~1 or --base origin/dev to check committed changes.",
    );
    return;
  }

  console.log(`check-changed: ${changed.length} changed file(s):`);
  for (const f of changed) console.log(`  - ${f}`);

  // 1. Lint
  if (opts.only === "all" || opts.only === "lint") {
    const fullLint = changed.some(
      (f) => f === "eslint.config.mjs" || f === "package.json" || f === "package-lock.json",
    );
    const lintTargets = changed.filter(
      (f) =>
        LINTABLE_RE.test(f) &&
        !f.startsWith(".next/") &&
        !f.startsWith(".claude/") &&
        !f.startsWith("node_modules/") &&
        fs.existsSync(f),
    );
    if (fullLint) {
      runStep("Lint (config changed -> full)", "npm", ["run", "lint"], opts.dryRun);
    } else if (lintTargets.length > 0) {
      runStep("Lint (changed files)", "npx", ["eslint", ...lintTargets], opts.dryRun);
    } else {
      console.log("\n▸ Lint: skipped (no JS/TS files changed)");
    }
  }

  // 2. Typecheck
  if (opts.only === "all" || opts.only === "types") {
    if (changed.some((f) => TYPECHECK_TRIGGER_RE.test(f))) {
      runStep("Typecheck", "npx", ["tsc", "--noEmit"], opts.dryRun);
    } else {
      console.log("\n▸ Typecheck: skipped (no TypeScript files changed)");
    }
  }

  // 3. Affected Unit & UI Tests
  if (opts.only === "all" || opts.only === "test") {
    const { runFullSuite, unitTests, uiTests } = selectAffectedTests(changed);
    if (runFullSuite) {
      runStep("Tests (dependencies changed -> full suite)", "npm", ["test"], opts.dryRun);
    } else if (unitTests.length === 0 && uiTests.length === 0) {
      console.log("\n▸ Tests: skipped (no affected unit/UI tests)");
    } else {
      if (unitTests.length > 0) {
        runStep(
          `Tests (unit: ${unitTests.length} file(s))`,
          "node",
          [
            "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
            "--experimental-strip-types",
            "--test",
            "--test-timeout=60000",
            "--test-force-exit",
            ...unitTests,
          ],
          opts.dryRun,
        );
      }
      if (uiTests.length > 0) {
        runStep(
          `Tests (jsdom UI: ${uiTests.length} file(s))`,
          "node",
          [
            "--import",
            "tsx",
            "--test",
            "--test-timeout=60000",
            "--test-force-exit",
            ...uiTests,
          ],
          opts.dryRun,
        );
      }
    }
  }

  console.log("\n✓ check-changed passed.");
}

main();
