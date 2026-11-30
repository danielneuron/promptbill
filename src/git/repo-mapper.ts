import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "../pricing/models.js";

export interface RepoResolution {
  repoName: string;
  repoRoot?: string;
}

const repoCache = new Map<string, RepoResolution>();
let diskCacheLoadedDir: string | null = null;
let diskCacheMap: Record<string, RepoResolution> = {};

function getDiskCachePath(): string {
  return path.join(getConfigDir(), "repo-cache.json");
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

function parseGitRemoteName(gitDirPath: string): string | null {
  try {
    let configPath = path.join(gitDirPath, "config");
    if (fs.statSync(gitDirPath).isFile()) {
      const content = fs.readFileSync(gitDirPath, "utf8").trim();
      const match = content.match(/^gitdir:\s*(.+)$/i);
      if (match) {
        const resolved = path.resolve(path.dirname(gitDirPath), match[1].trim());
        configPath = path.join(resolved, "config");
        if (!fs.existsSync(configPath)) {
          // Worktree points into .git/worktrees/<name>; walk up to common git config
          const commonDir = path.resolve(resolved, "..", "..");
          configPath = path.join(commonDir, "config");
        }
      }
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

/**
 * Resolves a session working directory to its enclosing Git repository name/root.
 * Falls back gracefully to the last path segment if the directory is not a Git repo
 * or no longer exists on disk.
 */
export function resolveRepoFromCwd(cwd?: string, fallbackName = "unassigned"): RepoResolution {
  if (!cwd || !cwd.trim()) {
    return { repoName: fallbackName };
  }
  const normalized = path.resolve(cwd);
  const cached = repoCache.get(normalized);
  if (cached) return cached;

  let cur = normalized;
  let foundRoot: string | undefined;
  let foundName: string | undefined;

  if (fs.existsSync(cur)) {
    while (true) {
      const dotGit = path.join(cur, ".git");
      if (fs.existsSync(dotGit)) {
        foundRoot = cur;
        foundName = parseGitRemoteName(dotGit) || path.basename(cur);
        break;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  let res: RepoResolution;
  if (foundRoot) {
    res = { repoName: foundName || path.basename(foundRoot), repoRoot: foundRoot };
    persistDiskCacheEntry(normalized, res);
  } else {
    const persisted = loadDiskCache()[normalized];
    res = persisted ?? { repoName: path.basename(normalized) || fallbackName };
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
}
