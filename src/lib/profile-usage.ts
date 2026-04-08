import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { getPaths, listProfiles } from "./codex-profiles";

const execFileAsync = promisify(execFile);
const WINDOW_DURATIONS = {
  "5h": 5 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
} as const;

type UsageWindowKey = keyof typeof WINDOW_DURATIONS;

type SwitchEvent = {
  profileId: string;
  switchedAt: string;
  switchedAtMs: number;
  accountId?: string;
  fingerprint?: string;
};

type SwitcherState = {
  activeProfileId?: string;
  switchedAt?: string;
  accountId?: string;
  fingerprint?: string;
};

type ThreadRecord = {
  id: string;
  rolloutPath: string;
};

type TokenUsageSnapshot = {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
};

export type UsageWindowSummary = TokenUsageSnapshot & {
  sessionCount: number;
};

export type ProfileUsageSummary = {
  tracked: boolean;
  trackedSince?: string;
  windows: Record<UsageWindowKey, UsageWindowSummary>;
};

export async function getProfileUsageSummaries(
  paths = getPaths(),
): Promise<Record<string, ProfileUsageSummary>> {
  try {
    const profiles = await listProfiles(paths);
    const summaries = Object.fromEntries(
      profiles.map((profile) => [profile.id, createEmptyProfileUsageSummary()]),
    ) as Record<string, ProfileUsageSummary>;

    const timeline = await readSwitchTimeline(paths);
    for (const event of timeline) {
      const summary = summaries[event.profileId];
      if (!summary) {
        continue;
      }

      summary.tracked = true;
      if (
        !summary.trackedSince ||
        Date.parse(event.switchedAt) < Date.parse(summary.trackedSince)
      ) {
        summary.trackedSince = event.switchedAt;
      }
    }

    if (timeline.length === 0) {
      return summaries;
    }

    const oldestCutoffMs = Date.now() - WINDOW_DURATIONS["24h"];
    const threads = await readRecentThreads(paths.codexDir, oldestCutoffMs);
    const sessionCounts = Object.fromEntries(
      profiles.map((profile) => [
        profile.id,
        {
          "5h": new Set<string>(),
          "24h": new Set<string>(),
        },
      ]),
    ) as Record<ProfileUsageKey, Record<UsageWindowKey, Set<string>>>;

    await Promise.all(
      threads.map((thread) =>
        accumulateThreadUsage(
          thread,
          timeline,
          oldestCutoffMs,
          summaries,
          sessionCounts,
        ),
      ),
    );

    for (const profile of profiles) {
      const counts = sessionCounts[profile.id];
      if (!counts) {
        continue;
      }

      summaries[profile.id].windows["5h"].sessionCount = counts["5h"].size;
      summaries[profile.id].windows["24h"].sessionCount = counts["24h"].size;
    }

    return summaries;
  } catch {
    return {};
  }
}

type ProfileUsageKey = string;

function createEmptyUsageWindowSummary(): UsageWindowSummary {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    sessionCount: 0,
  };
}

function createEmptyProfileUsageSummary(): ProfileUsageSummary {
  return {
    tracked: false,
    windows: {
      "5h": createEmptyUsageWindowSummary(),
      "24h": createEmptyUsageWindowSummary(),
    },
  };
}

async function readSwitchTimeline(
  paths: ReturnType<typeof getPaths>,
): Promise<SwitchEvent[]> {
  const events = await readSwitchEventsFile(paths.switchEventsPath);
  const state = await readJsonFile<SwitcherState>(paths.statePath, {});
  if (state.activeProfileId && state.switchedAt) {
    events.push({
      profileId: state.activeProfileId,
      switchedAt: state.switchedAt,
      switchedAtMs: Date.parse(state.switchedAt),
      accountId: state.accountId,
      fingerprint: state.fingerprint,
    });
  }

  const deduped = new Map<string, SwitchEvent>();
  for (const event of events) {
    if (
      !event.profileId ||
      !event.switchedAt ||
      Number.isNaN(event.switchedAtMs)
    ) {
      continue;
    }

    deduped.set(`${event.profileId}:${event.switchedAt}`, event);
  }

  return [...deduped.values()].sort(
    (left, right) => left.switchedAtMs - right.switchedAtMs,
  );
}

async function readSwitchEventsFile(filePath: string): Promise<SwitchEvent[]> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return raw
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Omit<SwitchEvent, "switchedAtMs">)
      .map((event) => ({
        ...event,
        switchedAtMs: Date.parse(event.switchedAt),
      }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }

    throw error;
  }
}

async function readRecentThreads(
  codexDir: string,
  cutoffSeconds: number,
): Promise<ThreadRecord[]> {
  const dbPath = await findLatestStateDatabasePath(codexDir);
  if (!dbPath) {
    return [];
  }

  const sql = [
    "SELECT id || char(9) || rollout_path",
    "FROM threads",
    `WHERE updated_at >= ${Math.floor(cutoffSeconds / 1000)}`,
    "ORDER BY updated_at DESC",
  ].join(" ");

  const rows = await querySqlite(dbPath, sql);
  return rows
    .map((row) => row.split("\t"))
    .filter((columns) => columns.length >= 2)
    .map(([id, rolloutPath]) => ({ id, rolloutPath }));
}

async function findLatestStateDatabasePath(
  codexDir: string,
): Promise<string | undefined> {
  const entries = await fs.readdir(codexDir);
  const matches = entries
    .filter((entry) => /^state_\d+\.sqlite$/.test(entry))
    .map((entry) => ({
      entry,
      version: Number(entry.match(/^state_(\d+)\.sqlite$/)?.[1] || 0),
    }))
    .sort((left, right) => right.version - left.version);

  return matches[0] ? path.join(codexDir, matches[0].entry) : undefined;
}

async function querySqlite(dbPath: string, sql: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync("sqlite3", ["-tabs", dbPath, sql], {
      maxBuffer: 1024 * 1024 * 8,
    });

    return stdout
      .split("\n")
      .map((line) => line.trimEnd())
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function accumulateThreadUsage(
  thread: ThreadRecord,
  timeline: SwitchEvent[],
  oldestCutoffMs: number,
  summaries: Record<string, ProfileUsageSummary>,
  sessionCounts: Record<ProfileUsageKey, Record<UsageWindowKey, Set<string>>>,
): Promise<void> {
  let raw: string;
  try {
    raw = await fs.readFile(thread.rolloutPath, "utf8");
  } catch {
    return;
  }

  let previous: TokenUsageSnapshot | undefined;

  for (const line of raw.split("\n")) {
    if (!line) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    const event = extractTokenUsageEvent(parsed);
    if (!event) {
      continue;
    }

    const delta = subtractUsageSnapshots(previous, event.usage);
    previous = event.usage;

    if (event.timestampMs < oldestCutoffMs || delta.totalTokens <= 0) {
      continue;
    }

    const profileId = resolveProfileIdAt(timeline, event.timestampMs);
    if (!profileId || !summaries[profileId]) {
      continue;
    }

    for (const windowKey of Object.keys(WINDOW_DURATIONS) as UsageWindowKey[]) {
      const cutoffMs = Date.now() - WINDOW_DURATIONS[windowKey];
      if (event.timestampMs < cutoffMs) {
        continue;
      }

      addUsageSnapshot(summaries[profileId].windows[windowKey], delta);
      sessionCounts[profileId]?.[windowKey].add(thread.id);
    }
  }
}

function extractTokenUsageEvent(
  parsed: unknown,
): { timestampMs: number; usage: TokenUsageSnapshot } | undefined {
  if (!parsed || typeof parsed !== "object") {
    return undefined;
  }

  const record = parsed as {
    timestamp?: string;
    type?: string;
    payload?: {
      type?: string;
      info?: {
        total_token_usage?: {
          input_tokens?: number;
          cached_input_tokens?: number;
          output_tokens?: number;
          reasoning_output_tokens?: number;
          total_tokens?: number;
        };
      };
    };
  };

  if (
    record.type !== "event_msg" ||
    record.payload?.type !== "token_count" ||
    !record.payload.info?.total_token_usage ||
    !record.timestamp
  ) {
    return undefined;
  }

  const timestampMs = Date.parse(record.timestamp);
  if (Number.isNaN(timestampMs)) {
    return undefined;
  }

  return {
    timestampMs,
    usage: normalizeUsageSnapshot(record.payload.info.total_token_usage),
  };
}

function normalizeUsageSnapshot(snapshot: {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
  reasoning_output_tokens?: number;
  total_tokens?: number;
}): TokenUsageSnapshot {
  return {
    inputTokens: snapshot.input_tokens || 0,
    cachedInputTokens: snapshot.cached_input_tokens || 0,
    outputTokens: snapshot.output_tokens || 0,
    reasoningOutputTokens: snapshot.reasoning_output_tokens || 0,
    totalTokens: snapshot.total_tokens || 0,
  };
}

function subtractUsageSnapshots(
  previous: TokenUsageSnapshot | undefined,
  current: TokenUsageSnapshot,
): TokenUsageSnapshot {
  if (!previous) {
    return current;
  }

  return {
    inputTokens: Math.max(0, current.inputTokens - previous.inputTokens),
    cachedInputTokens: Math.max(
      0,
      current.cachedInputTokens - previous.cachedInputTokens,
    ),
    outputTokens: Math.max(0, current.outputTokens - previous.outputTokens),
    reasoningOutputTokens: Math.max(
      0,
      current.reasoningOutputTokens - previous.reasoningOutputTokens,
    ),
    totalTokens: Math.max(0, current.totalTokens - previous.totalTokens),
  };
}

function addUsageSnapshot(
  target: UsageWindowSummary,
  delta: TokenUsageSnapshot,
): void {
  target.inputTokens += delta.inputTokens;
  target.cachedInputTokens += delta.cachedInputTokens;
  target.outputTokens += delta.outputTokens;
  target.reasoningOutputTokens += delta.reasoningOutputTokens;
  target.totalTokens += delta.totalTokens;
}

function resolveProfileIdAt(
  timeline: SwitchEvent[],
  timestampMs: number,
): string | undefined {
  let left = 0;
  let right = timeline.length - 1;
  let matched: SwitchEvent | undefined;

  while (left <= right) {
    const middle = Math.floor((left + right) / 2);
    const candidate = timeline[middle];

    if (candidate.switchedAtMs <= timestampMs) {
      matched = candidate;
      left = middle + 1;
    } else {
      right = middle - 1;
    }
  }

  return matched?.profileId;
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return fallback;
    }

    throw error;
  }
}
