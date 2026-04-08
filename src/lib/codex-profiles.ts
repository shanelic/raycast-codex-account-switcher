import { getPreferenceValues } from "@raycast/api";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";

export type AuthFile = {
  auth_mode?: string;
  last_refresh?: string;
  tokens?: {
    access_token?: string;
    account_id?: string;
    id_token?: string;
    refresh_token?: string;
  };
  OPENAI_API_KEY?: unknown;
  [key: string]: unknown;
};

export type ProfileRecord = {
  id: string;
  name: string;
  accountId?: string;
  email?: string;
  authMode?: string;
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
};

type SwitcherState = {
  activeProfileId?: string;
  accountId?: string;
  fingerprint?: string;
  switchedAt?: string;
};

type ExtensionPreferences = {
  codexDirectory?: string;
  profileStoreDirectory?: string;
};

export type CurrentAuthStatus = {
  authExists: boolean;
  accountId?: string;
  email?: string;
  authMode?: string;
  fingerprint?: string;
  activeProfileId?: string;
};

type Paths = {
  codexDir: string;
  authPath: string;
  storeDir: string;
  profilesDir: string;
  metadataPath: string;
  statePath: string;
  switchEventsPath: string;
};

const METADATA_FILENAME = "profiles.json";
const STATE_FILENAME = "state.json";
const SWITCH_EVENTS_FILENAME = "switch-events.jsonl";

export function getPaths(): Paths {
  const preferences = getPreferenceValues<ExtensionPreferences>();
  const codexDir = expandHome(preferences.codexDirectory || "~/.codex");
  const storeDir = expandHome(
    preferences.profileStoreDirectory || "~/.codex-profile-switcher",
  );

  return {
    codexDir,
    authPath: path.join(codexDir, "auth.json"),
    storeDir,
    profilesDir: path.join(storeDir, "profiles"),
    metadataPath: path.join(storeDir, METADATA_FILENAME),
    statePath: path.join(storeDir, STATE_FILENAME),
    switchEventsPath: path.join(storeDir, SWITCH_EVENTS_FILENAME),
  };
}

export async function listProfiles(
  paths = getPaths(),
): Promise<ProfileRecord[]> {
  await ensureStore(paths);
  const metadata = await readJsonFile<ProfileRecord[]>(paths.metadataPath, []);

  return metadata
    .filter((profile) => Boolean(profile?.id) && Boolean(profile?.name))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export async function getCurrentAuthStatus(
  paths = getPaths(),
): Promise<CurrentAuthStatus> {
  const currentAuth = await readCurrentAuth(paths);
  if (!currentAuth) {
    return { authExists: false };
  }

  const profiles = await listProfiles(paths);
  const state = await readJsonFile<SwitcherState>(paths.statePath, {});
  const fingerprint = fingerprintAuth(currentAuth);
  const identity = getIdentity(currentAuth);

  let activeProfileId: string | undefined;
  if (
    state.activeProfileId &&
    ((state.accountId &&
      identity.accountId &&
      state.accountId === identity.accountId) ||
      (state.fingerprint && state.fingerprint === fingerprint))
  ) {
    activeProfileId = profiles.find(
      (profile) => profile.id === state.activeProfileId,
    )?.id;
  }

  if (!activeProfileId) {
    activeProfileId = profiles.find(
      (profile) => profile.fingerprint === fingerprint,
    )?.id;
  }

  return {
    authExists: true,
    accountId: identity.accountId,
    email: identity.email,
    authMode: currentAuth.auth_mode,
    fingerprint,
    activeProfileId,
  };
}

export async function createProfileFromCurrent(
  name: string,
  paths = getPaths(),
): Promise<ProfileRecord> {
  const currentAuth = await requireCurrentAuth(paths);
  const now = new Date().toISOString();
  const profile: ProfileRecord = buildProfileRecord(
    makeProfileId(name),
    name.trim(),
    currentAuth,
    now,
    now,
  );

  await ensureStore(paths);
  await writeJsonFile(
    getProfileAuthPath(paths, profile.id),
    currentAuth,
    0o600,
  );
  const profiles = await listProfiles(paths);
  profiles.push(profile);
  await writeJsonFile(paths.metadataPath, sortProfiles(profiles));

  return profile;
}

export async function updateProfileFromCurrent(
  profileId: string,
  paths = getPaths(),
): Promise<ProfileRecord> {
  const currentAuth = await requireCurrentAuth(paths);
  const profiles = await listProfiles(paths);
  const existing = profiles.find((profile) => profile.id === profileId);
  if (!existing) {
    throw new Error("找不到指定的 profile。");
  }

  const updated = buildProfileRecord(
    profileId,
    existing.name,
    currentAuth,
    existing.createdAt,
    new Date().toISOString(),
  );
  const nextProfiles = profiles.map((profile) =>
    profile.id === profileId ? updated : profile,
  );

  await writeJsonFile(getProfileAuthPath(paths, profileId), currentAuth, 0o600);
  await writeJsonFile(paths.metadataPath, sortProfiles(nextProfiles));

  return updated;
}

export async function renameProfile(
  profileId: string,
  name: string,
  paths = getPaths(),
): Promise<ProfileRecord> {
  const profiles = await listProfiles(paths);
  const existing = profiles.find((profile) => profile.id === profileId);
  if (!existing) {
    throw new Error("找不到指定的 profile。");
  }

  const updated: ProfileRecord = {
    ...existing,
    name: name.trim(),
    updatedAt: new Date().toISOString(),
  };

  await writeJsonFile(
    paths.metadataPath,
    sortProfiles(
      profiles.map((profile) => (profile.id === profileId ? updated : profile)),
    ),
  );

  return updated;
}

export async function deleteProfile(
  profileId: string,
  paths = getPaths(),
): Promise<void> {
  const profiles = await listProfiles(paths);
  const nextProfiles = profiles.filter((profile) => profile.id !== profileId);

  await fs.rm(getProfileAuthPath(paths, profileId), { force: true });
  await writeJsonFile(paths.metadataPath, sortProfiles(nextProfiles));

  const state = await readJsonFile<SwitcherState>(paths.statePath, {});
  if (state.activeProfileId === profileId) {
    await writeJsonFile(paths.statePath, {});
  }
}

export async function switchToProfile(
  profileId: string,
  paths = getPaths(),
): Promise<ProfileRecord> {
  const profiles = await listProfiles(paths);
  const target = profiles.find((profile) => profile.id === profileId);
  if (!target) {
    throw new Error("找不到指定的 profile。");
  }

  await syncManagedCurrentProfile(paths);

  const targetAuth = await readJsonFile<AuthFile | null>(
    getProfileAuthPath(paths, profileId),
    null,
  );
  if (!targetAuth) {
    throw new Error("這個 profile 的 auth.json 備份不存在。");
  }

  await writeJsonFile(paths.authPath, targetAuth, 0o600);
  const switchedAt = new Date().toISOString();
  await writeJsonFile(paths.statePath, {
    activeProfileId: target.id,
    accountId: target.accountId,
    fingerprint: target.fingerprint,
    switchedAt,
  });
  await appendSwitchEvent(paths, {
    profileId: target.id,
    accountId: target.accountId,
    fingerprint: target.fingerprint,
    switchedAt,
  });

  return target;
}

export async function getProfile(
  profileId: string,
  paths = getPaths(),
): Promise<ProfileRecord | undefined> {
  const profiles = await listProfiles(paths);
  return profiles.find((profile) => profile.id === profileId);
}

function expandHome(input: string): string {
  if (input === "~") {
    return os.homedir();
  }

  if (input.startsWith("~/")) {
    return path.join(os.homedir(), input.slice(2));
  }

  return input;
}

async function ensureStore(paths: Paths): Promise<void> {
  await fs.mkdir(paths.profilesDir, { recursive: true });
}

async function readCurrentAuth(paths: Paths): Promise<AuthFile | null> {
  return readJsonFile<AuthFile | null>(paths.authPath, null);
}

async function requireCurrentAuth(paths: Paths): Promise<AuthFile> {
  const currentAuth = await readCurrentAuth(paths);
  if (!currentAuth) {
    throw new Error(`找不到 ${paths.authPath}，請先登入 Codex。`);
  }

  return currentAuth;
}

async function syncManagedCurrentProfile(paths: Paths): Promise<void> {
  const currentAuth = await readCurrentAuth(paths);
  if (!currentAuth) {
    return;
  }

  const state = await readJsonFile<SwitcherState>(paths.statePath, {});
  if (!state.activeProfileId) {
    return;
  }

  const profiles = await listProfiles(paths);
  const activeProfile = profiles.find(
    (profile) => profile.id === state.activeProfileId,
  );
  if (!activeProfile) {
    return;
  }

  const currentIdentity = getIdentity(currentAuth);
  const currentFingerprint = fingerprintAuth(currentAuth);
  const isSameManagedProfile =
    (state.accountId &&
      currentIdentity.accountId &&
      state.accountId === currentIdentity.accountId) ||
    (state.fingerprint && state.fingerprint === currentFingerprint);

  if (!isSameManagedProfile) {
    return;
  }

  const updatedProfile = buildProfileRecord(
    activeProfile.id,
    activeProfile.name,
    currentAuth,
    activeProfile.createdAt,
    new Date().toISOString(),
  );

  await writeJsonFile(
    getProfileAuthPath(paths, activeProfile.id),
    currentAuth,
    0o600,
  );
  await writeJsonFile(
    paths.metadataPath,
    sortProfiles(
      profiles.map((profile) =>
        profile.id === activeProfile.id ? updatedProfile : profile,
      ),
    ),
  );
}

async function appendSwitchEvent(
  paths: Paths,
  event: {
    profileId: string;
    accountId?: string;
    fingerprint?: string;
    switchedAt: string;
  },
): Promise<void> {
  await fs.mkdir(path.dirname(paths.switchEventsPath), { recursive: true });
  await fs.appendFile(paths.switchEventsPath, `${JSON.stringify(event)}\n`, {
    mode: 0o644,
  });
}

function buildProfileRecord(
  id: string,
  name: string,
  auth: AuthFile,
  createdAt: string,
  updatedAt: string,
): ProfileRecord {
  const identity = getIdentity(auth);

  return {
    id,
    name,
    accountId: identity.accountId,
    email: identity.email,
    authMode: auth.auth_mode,
    fingerprint: fingerprintAuth(auth),
    createdAt,
    updatedAt,
  };
}

function getIdentity(auth: AuthFile): { accountId?: string; email?: string } {
  const accountId = auth.tokens?.account_id;
  const idTokenPayload = decodeJwtPayload(auth.tokens?.id_token);

  return {
    accountId,
    email:
      readString(idTokenPayload?.email) ||
      readString(idTokenPayload?.preferred_username),
  };
}

function decodeJwtPayload(token?: string): Record<string, unknown> | undefined {
  if (!token) {
    return undefined;
  }

  const parts = token.split(".");
  if (parts.length < 2) {
    return undefined;
  }

  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const decoded = Buffer.from(padded, "base64").toString("utf8");
    const parsed = JSON.parse(decoded);

    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function fingerprintAuth(auth: AuthFile): string {
  return createHash("sha256")
    .update(stableStringify(auth))
    .digest("hex")
    .slice(0, 12);
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortValue);
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nestedValue]) => [key, sortValue(nestedValue)]),
    );
  }

  return value;
}

function makeProfileId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);

  const base = slug || "profile";
  return `${base}-${Date.now().toString(36)}`;
}

function getProfileAuthPath(paths: Paths, profileId: string): string {
  return path.join(paths.profilesDir, `${profileId}.json`);
}

function sortProfiles(profiles: ProfileRecord[]): ProfileRecord[] {
  return [...profiles].sort((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );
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

async function writeJsonFile(
  filePath: string,
  value: unknown,
  mode = 0o644,
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const content = `${JSON.stringify(value, null, 2)}\n`;

  try {
    const stat = await fs.lstat(filePath);
    if (stat.isSymbolicLink()) {
      await fs.writeFile(filePath, content, { mode });
      return;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, content, { mode });
  await fs.rename(tempPath, filePath);
}
