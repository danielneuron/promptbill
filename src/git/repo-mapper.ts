import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "../pricing/models.js";

export interface RepoResolution {
  repoName: string;
  repoRoot?: string;
}

export interface WorktreeRecord {
  cwd: string;
  normalizedCwd: string;
  repoName: string;
  repoRoot: string;
  gitDir?: string;
  commonDir?: string;
  branch?: string;
  createdAt: string;
  updatedAt: string;
  pid?: number;
}

export type WorktreeState = "active" | "stale_orphan" | "pruned_mapped";

export interface WorktreeStatusEntry extends WorktreeRecord {
  existsOnDisk: boolean;
  hasDotGit: boolean;
  lastActivityAt: string;
  idleMinutes: number;
  state: WorktreeState;
  mapFile: string;
}

const HOOK_START_MARKER = "# >>> promptbill worktree hook >>>";
const HOOK_END_MARKER = "# <<< promptbill worktree hook <<<";

const repoCache = new Map<string, RepoResolution>();
let diskCacheLoadedDir: string | null = null;
let diskCacheMap: Record<string, RepoResolution> = {};
let worktreeCacheLoadedDir: string | null = null;
let worktreeCacheMap: Map<string, WorktreeRecord> = new Map();

function getDiskCachePath(): string {
  return path.join(getConfigDir(), "repo-cache.json");
}

function getWorktreeMapDir(): string {
  return path.join(getConfigDir(), "worktree-map");
}

function hashWorktreeKey(normalizedCwd: string): string {
  return createHash("sha256").update(normalizedCwd).digest("hex");
}

function loadDiskCache(): Record<string, RepoResolution> {
  const dir = getConfigDir();
  if (diskCacheLoadedDir === dir) return diskCacheMap;
  diskCacheLoadedDir = dir;
  diskCacheMap = {};
  try {
    const file = path.join(dir, "repo-cache.json");
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        diskCacheMap = parsed as Record<string, RepoResolution>;
      }
    }
  } catch {
    diskCacheMap = {};
  }
  return diskCacheMap;
}

function readWorktreeMapEntries(forceReload = false): Map<string, WorktreeRecord> {
  const dir = getConfigDir();
  if (!forceReload && worktreeCacheLoadedDir === dir) return worktreeCacheMap;
  worktreeCacheLoadedDir = dir;
  const loaded = new Map<string, WorktreeRecord>();
  try {
    const mapDir = getWorktreeMapDir();
    if (fs.existsSync(mapDir)) {
      for (const entry of fs.readdirSync(mapDir)) {
        if (!entry.endsWith(".json")) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(mapDir, entry), "utf8")) as Partial<WorktreeRecord>;
          if (
            parsed &&
            typeof parsed.normalizedCwd === "string" &&
            typeof parsed.repoName === "string" &&
            typeof parsed.repoRoot === "string" &&
            typeof parsed.createdAt === "string" &&
            typeof parsed.updatedAt === "string"
          ) {
            loaded.set(parsed.normalizedCwd, parsed as WorktreeRecord);
          }
        } catch {
          // Skip malformed entries without failing scans
        }
      }
    }
  } catch {
    // Ignore unreadable map dir
  }
  worktreeCacheMap = loaded;
  return loaded;
}

function writeFileAtomic(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(targetPath, path.extname(targetPath));
  const tmpPath = path.join(dir, `${base}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

function persistDiskCacheEntry(normalizedCwd: string, res: RepoResolution): void {
  try {
    const cache = loadDiskCache();
    const prev = cache[normalizedCwd];
    if (prev && prev.repoName === res.repoName && prev.repoRoot === res.repoRoot) return;
    cache[normalizedCwd] = res;
    const file = getDiskCachePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cache, null, 2), "utf8");
  } catch {
    // Never fail scans on read-only environments
  }
}

function resolveGitDirs(dotGitPath: string): { gitDir: string; commonDir: string } | null {
  try {
    const stat = fs.statSync(dotGitPath);
    if (stat.isDirectory()) {
      return { gitDir: dotGitPath, commonDir: dotGitPath };
    }
    if (stat.isFile()) {
      const content = fs.readFileSync(dotGitPath, "utf8").trim();
      const match = content.match(/^gitdir:\s*(.+)$/i);
      if (!match) return null;
      const gitDir = path.resolve(path.dirname(dotGitPath), match[1].trim());
      const commondirFile = path.join(gitDir, "commondir");
      if (fs.existsSync(commondirFile)) {
        const relCommon = fs.readFileSync(commondirFile, "utf8").trim();
        if (relCommon) {
          return { gitDir, commonDir: path.resolve(gitDir, relCommon) };
        }
      }
      if (fs.existsSync(path.join(gitDir, "config"))) {
        return { gitDir, commonDir: gitDir };
      }
      // Worktree points into .git/worktrees/<name>; walk up to common git dir
      return { gitDir, commonDir: path.resolve(gitDir, "..", "..") };
    }
  } catch {
    return null;
  }
  return null;
}

function parseBranchFromGitDir(gitDir: string): string | undefined {
  try {
    const headPath = path.join(gitDir, "HEAD");
    if (!fs.existsSync(headPath)) return undefined;
    const head = fs.readFileSync(headPath, "utf8").trim();
    const match = head.match(/^ref:\s*refs\/heads\/(.+)$/);
    if (match) return match[1].trim();
    if (/^[0-9a-f]{7,40}$/i.test(head)) return head.slice(0, 8);
    return undefined;
  } catch {
    return undefined;
  }
}

function parseGitRemoteName(gitDirPath: string): string | null {
  try {
    const dirs = resolveGitDirs(gitDirPath);
    if (!dirs) return null;
    let configPath = path.join(dirs.gitDir, "config");
    if (!fs.existsSync(configPath)) {
      configPath = path.join(dirs.commonDir, "config");
    }
    if (!fs.existsSync(configPath)) return null;
    const cfg = fs.readFileSync(configPath, "utf8");
    const originBlock = cfg.match(/\[remote\s+"origin"\]([\s\S]*?)(\n\[|$)/);
    const searchArea = originBlock ? originBlock[1] : cfg;
    const urlMatch = searchArea.match(/^\s*url\s*=\s*(.+)$/m);
    if (!urlMatch) return null;
    const rawUrl = urlMatch[1].trim().replace(/\.git$/i, "");
    const parts = rawUrl.split(/[/:]/).filter(Boolean);
    const name = parts[parts.length - 1];
    return name || null;
  } catch {
    return null;
  }
}

function findEnclosingGit(startPath: string): { repoRoot: string; dotGitPath: string } | null {
  if (!fs.existsSync(startPath)) return null;
  let cur = startPath;
  while (true) {
    const dotGit = path.join(cur, ".git");
    if (fs.existsSync(dotGit)) {
      return { repoRoot: cur, dotGitPath: dotGit };
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function matchLongestPrefix<T>(
  normalizedCwd: string,
  keys: Iterable<string>,
  getter: (key: string) => T | undefined,
): T | undefined {
  let bestKey = "";
  let bestVal: T | undefined;
  for (const key of keys) {
    if (normalizedCwd === key || normalizedCwd.startsWith(key + path.sep)) {
      if (key.length > bestKey.length) {
        bestKey = key;
        bestVal = getter(key);
      }
    }
  }
  return bestVal;
}

/**
 * Records a create-time worktree mapping as an atomic, lock-free per-worktree JSON file
 * under `~/.promptbill/worktree-map/<sha256>.json` (safe for concurrent worker spawns).
 */
export function recordWorktreeMapping(cwd?: string): WorktreeRecord | null {
  const rawCwd = cwd || process.cwd();
  if (!rawCwd || !rawCwd.trim()) return null;
  const normalizedCwd = path.resolve(rawCwd);
  const found = findEnclosingGit(normalizedCwd);
  if (!found) return null;

  const dirs = resolveGitDirs(found.dotGitPath);
  const repoName = parseGitRemoteName(found.dotGitPath) || path.basename(found.repoRoot);
  const branch = dirs ? parseBranchFromGitDir(dirs.gitDir) : undefined;
  const nowIso = new Date().toISOString();
  const mapFile = path.join(getWorktreeMapDir(), `${hashWorktreeKey(normalizedCwd)}.json`);

  let createdAt = nowIso;
  try {
    if (fs.existsSync(mapFile)) {
      const existing = JSON.parse(fs.readFileSync(mapFile, "utf8")) as Partial<WorktreeRecord>;
      if (typeof existing.createdAt === "string" && existing.createdAt.trim()) {
        createdAt = existing.createdAt;
      }
    }
  } catch {
    // Replace corrupted file atomically
  }

  const record: WorktreeRecord = {
    cwd: rawCwd,
    normalizedCwd,
    repoName,
    repoRoot: found.repoRoot,
    ...(dirs ? { gitDir: dirs.gitDir, commonDir: dirs.commonDir } : {}),
    ...(branch ? { branch } : {}),
    createdAt,
    updatedAt: nowIso,
    pid: process.pid,
  };

  writeFileAtomic(mapFile, JSON.stringify(record, null, 2) + "\n");

  const wtCache = readWorktreeMapEntries();
  wtCache.set(normalizedCwd, record);
  const res: RepoResolution = { repoName: record.repoName, repoRoot: record.repoRoot };
  repoCache.set(normalizedCwd, res);
  persistDiskCacheEntry(normalizedCwd, res);

  return record;
}

/**
 * Inspects all recorded worktree mappings and classifies each as active, stale_orphan, or pruned_mapped.
 */
export function inspectWorktrees(options?: { orphanMinutes?: number; nowMs?: number }): WorktreeStatusEntry[] {
  const orphanMinutes = Number.isFinite(options?.orphanMinutes) ? Math.max(0, Number(options?.orphanMinutes)) : 45;
  const nowMs = Number.isFinite(options?.nowMs) ? Number(options?.nowMs) : Date.now();
  const mapDir = getWorktreeMapDir();
  const entries = readWorktreeMapEntries(true);
  const result: WorktreeStatusEntry[] = [];

  for (const rec of entries.values()) {
    const mapFile = path.join(mapDir, `${hashWorktreeKey(rec.normalizedCwd)}.json`);
    const existsOnDisk = fs.existsSync(rec.normalizedCwd);
    const dotGitPath = path.join(rec.normalizedCwd, ".git");
    const hasDotGit = existsOnDisk && fs.existsSync(dotGitPath);

    let lastActivityMs = Math.max(
      Date.parse(rec.updatedAt) || 0,
      Date.parse(rec.createdAt) || 0,
    );

    if (existsOnDisk) {
      try {
        lastActivityMs = Math.max(lastActivityMs, fs.statSync(rec.normalizedCwd).mtimeMs);
      } catch {
        // Ignore stat race
      }
    }
    if (hasDotGit) {
      try {
        lastActivityMs = Math.max(lastActivityMs, fs.statSync(dotGitPath).mtimeMs);
      } catch {
        // Ignore stat race
      }
    }

    const idleMinutes = Math.max(0, Math.round((nowMs - lastActivityMs) / 60_000));
    const state: WorktreeState = !existsOnDisk
      ? "pruned_mapped"
      : idleMinutes >= orphanMinutes
        ? "stale_orphan"
        : "active";

    result.push({
      ...rec,
      existsOnDisk,
      hasDotGit,
      lastActivityAt: new Date(lastActivityMs || nowMs).toISOString(),
      idleMinutes,
      state,
      mapFile,
    });
  }

  return result.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
}

/**
 * Removes aged worktree mapping files. Defaults to prunedOnly=true so live worktrees remain mapped.
 */
export function pruneWorktreeMappings(options?: {
  olderThanDays?: number;
  prunedOnly?: boolean;
  nowMs?: number;
}): { removed: number; kept: number } {
  const olderThanDays = Number.isFinite(options?.olderThanDays) ? Math.max(0, Number(options?.olderThanDays)) : 30;
  const prunedOnly = options?.prunedOnly !== false;
  const nowMs = Number.isFinite(options?.nowMs) ? Number(options?.nowMs) : Date.now();
  const cutoffMs = nowMs - olderThanDays * 86_400_000;

  const statuses = inspectWorktrees({ nowMs });
  let removed = 0;
  let kept = 0;

  for (const st of statuses) {
    const activityMs = Date.parse(st.lastActivityAt) || 0;
    const isOld = activityMs <= cutoffMs;
    const eligible = prunedOnly ? !st.existsOnDisk && isOld : isOld;
    if (eligible) {
      try {
        if (fs.existsSync(st.mapFile)) fs.unlinkSync(st.mapFile);
        removed += 1;
      } catch {
        kept += 1;
      }
    } else {
      kept += 1;
    }
  }

  clearRepoCache();
  return { removed, kept };
}

/**
 * Installs an idempotent, non-blocking post-checkout hook into the shared git common dir
 * so ephemeral worktrees record their attribution at creation time.
 */
export function installWorktreeHook(repoDir?: string): {
  hookPath: string;
  commonDir: string;
  installed: boolean;
  alreadyPresent: boolean;
} {
  const targetDir = path.resolve(repoDir || process.cwd());
  let commonDir: string | null = null;

  try {
    const out = execFileSync("git", ["-C", targetDir, "rev-parse", "--git-common-dir"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out) {
      commonDir = path.resolve(targetDir, out);
    }
  } catch {
    // Fallback to pure filesystem lookup when git binary is unavailable
  }

  if (!commonDir) {
    const found = findEnclosingGit(targetDir);
    if (!found) {
      throw new Error(`No Git repository found at or above "${targetDir}".`);
    }
    const dirs = resolveGitDirs(found.dotGitPath);
    if (!dirs) {
      throw new Error(`Could not resolve Git common directory from "${found.dotGitPath}".`);
    }
    commonDir = dirs.commonDir;
  }

  const hooksDir = path.join(commonDir, "hooks");
  fs.mkdirSync(hooksDir, { recursive: true });
  const hookPath = path.join(hooksDir, "post-checkout");

  let existing = "";
  if (fs.existsSync(hookPath)) {
    existing = fs.readFileSync(hookPath, "utf8");
    if (existing.includes(HOOK_START_MARKER)) {
      return { hookPath, commonDir, installed: false, alreadyPresent: true };
    }
  }

  const snippet = [
    HOOK_START_MARKER,
    '(promptbill worktree record "$PWD" >/dev/null 2>&1 || npx --no-install promptbill worktree record "$PWD" >/dev/null 2>&1 || true)',
    HOOK_END_MARKER,
  ].join("\n");

  const nextContent = existing
    ? `${existing.replace(/\s*$/, "\n\n")}${snippet}\n`
    : `#!/bin/sh\n${snippet}\n`;

  fs.writeFileSync(hookPath, nextContent, "utf8");
  try {
    fs.chmodSync(hookPath, 0o755);
  } catch {
    // Best-effort on Windows / non-POSIX filesystems
  }

  return { hookPath, commonDir, installed: true, alreadyPresent: false };
}

/**
 * Resolves a session working directory to its enclosing Git repository name/root.
 * Falls back gracefully to create-time worktree-map (exact & longest parent prefix),
 * legacy repo-cache.json, and finally the trailing path segment.
 */
export function resolveRepoFromCwd(cwd?: string, fallbackName = "unassigned"): RepoResolution {
  if (!cwd || !cwd.trim()) {
    return { repoName: fallbackName };
  }
  const normalized = path.resolve(cwd);
  const cached = repoCache.get(normalized);
  if (cached) return cached;

  const found = findEnclosingGit(normalized);
  let res: RepoResolution;
  if (found) {
    const foundName = parseGitRemoteName(found.dotGitPath) || path.basename(found.repoRoot);
    res = { repoName: foundName, repoRoot: found.repoRoot };
    persistDiskCacheEntry(normalized, res);
  } else {
    const wtMap = readWorktreeMapEntries();
    const wtExact = wtMap.get(normalized);
    const wtMatch = wtExact ?? matchLongestPrefix(normalized, wtMap.keys(), (k) => wtMap.get(k));
    if (wtMatch) {
      res = { repoName: wtMatch.repoName, repoRoot: wtMatch.repoRoot };
    } else {
      const legacy = loadDiskCache();
      const legacyMatch =
        legacy[normalized] ?? matchLongestPrefix(normalized, Object.keys(legacy), (k) => legacy[k]);
      res = legacyMatch ?? { repoName: path.basename(normalized) || fallbackName };
    }
  }

  repoCache.set(normalized, res);
  return res;
}

/**
 * Decodes Claude Code encoded project directory names like "-home-user-projects-acme-api"
 * when an individual JSONL event lacks an explicit `cwd` field.
 */
export function inferProjectNameFromClaudeDir(dirName: string): string {
  const cleaned = dirName.replace(/^-+/, "").trim();
  if (!cleaned) return "unassigned";
  const segments = cleaned.split("-").filter(Boolean);
  if (segments.length <= 2) return cleaned;
  // Take trailing 1-2 meaningful segments as fallback project label
  return segments.slice(-2).join("-");
}

/**
 * Returns sanitized git commit subjects (never code diffs or prompts) for a repo on a given date,
 * used in the optional Pro Client Audit Appendix.
 */
export function getSanitizedCommitHint(repoRoot: string | undefined, date: string): string | undefined {
  if (!repoRoot || !fs.existsSync(path.join(repoRoot, ".git"))) return undefined;
  try {
    const out = execFileSync(
      "git",
      [
        "-C",
        repoRoot,
        "log",
        `--since=${date} 00:00:00`,
        `--until=${date} 23:59:59`,
        "--pretty=format:%s",
        "-n",
        "2",
      ],
      { encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    if (!out) return undefined;
    const subjects = out
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s.length > 64 ? `${s.slice(0, 61)}...` : s));
    return subjects.join("; ");
  } catch {
    return undefined;
  }
}

export function clearRepoCache(): void {
  repoCache.clear();
  diskCacheLoadedDir = null;
  diskCacheMap = {};
  worktreeCacheLoadedDir = null;
  worktreeCacheMap = new Map();
}
