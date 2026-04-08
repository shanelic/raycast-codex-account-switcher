import {
  Action,
  ActionPanel,
  Alert,
  Color,
  confirmAlert,
  Form,
  Icon,
  List,
  Toast,
  showToast,
  useNavigation,
} from "@raycast/api";
import { useEffect, useState } from "react";
import {
  CurrentAuthStatus,
  ProfileRecord,
  createProfileFromCurrent,
  deleteProfile,
  getCurrentAuthStatus,
  getPaths,
  listProfiles,
  renameProfile,
  switchToProfile,
  updateProfileFromCurrent,
} from "./lib/codex-profiles";
import {
  ProfileUsageSummary,
  getProfileUsageSummaries,
} from "./lib/profile-usage";

type ScreenState = {
  profiles: ProfileRecord[];
  currentStatus: CurrentAuthStatus;
  usageByProfile: Record<string, ProfileUsageSummary>;
};

const defaultScreenState: ScreenState = {
  profiles: [],
  currentStatus: {
    authExists: false,
  },
  usageByProfile: {},
};

export default function Command() {
  const [state, setState] = useState<ScreenState>(defaultScreenState);
  const [isLoading, setIsLoading] = useState(true);
  const [searchText, setSearchText] = useState("");

  async function reload() {
    setIsLoading(true);

    try {
      const [profiles, currentStatus, usageByProfile] = await Promise.all([
        listProfiles(),
        getCurrentAuthStatus(),
        getProfileUsageSummaries(),
      ]);
      setState({ profiles, currentStatus, usageByProfile });
    } catch (error) {
      await showFailure(error, "載入 profiles 失敗");
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    reload();
  }, []);

  const filteredProfiles = state.profiles.filter((profile) => {
    const keyword = searchText.trim().toLowerCase();
    if (!keyword) {
      return true;
    }

    return [profile.name, profile.email, profile.accountId, profile.authMode]
      .filter(Boolean)
      .some((value) => value!.toLowerCase().includes(keyword));
  });

  const currentTitle =
    state.currentStatus.email ||
    state.currentStatus.accountId ||
    "目前 auth.json";
  const currentSubtitle = state.currentStatus.authExists
    ? state.currentStatus.activeProfileId
      ? "目前由 extension 管理"
      : "目前未對應到已儲存 profile"
    : "找不到 auth.json";
  const activeUsage = state.currentStatus.activeProfileId
    ? state.usageByProfile[state.currentStatus.activeProfileId]
    : undefined;

  return (
    <List
      isLoading={isLoading}
      searchBarPlaceholder="搜尋 profile"
      onSearchTextChange={setSearchText}
      searchText={searchText}
      isShowingDetail
    >
      <List.Section title="Current Auth">
        <List.Item
          title={currentTitle}
          subtitle={currentSubtitle}
          icon={
            state.currentStatus.authExists
              ? Icon.PersonCircle
              : Icon.ExclamationMark
          }
          accessories={buildCurrentAccessories(state.currentStatus)}
          detail={
            <List.Item.Detail
              markdown={buildCurrentMarkdown(state.currentStatus, activeUsage)}
              metadata={
                <List.Item.Detail.Metadata>
                  <List.Item.Detail.Metadata.Label
                    title="Codex Directory"
                    text={getPaths().codexDir}
                  />
                  <List.Item.Detail.Metadata.Label
                    title="Profile Store"
                    text={getPaths().storeDir}
                  />
                  <List.Item.Detail.Metadata.Separator />
                  <List.Item.Detail.Metadata.Label
                    title="Tracked 5H"
                    text={formatTrackedWindow(activeUsage, "5h")}
                  />
                  <List.Item.Detail.Metadata.Label
                    title="Tracked 24H"
                    text={formatTrackedWindow(activeUsage, "24h")}
                  />
                </List.Item.Detail.Metadata>
              }
            />
          }
          actions={
            <ActionPanel>
              <Action.Push
                title="新增目前帳號為 Profile"
                icon={Icon.Plus}
                target={<CreateProfileForm onSaved={reload} />}
              />
              <Action
                title="重新整理"
                icon={Icon.ArrowClockwise}
                onAction={reload}
              />
            </ActionPanel>
          }
        />
      </List.Section>

      <List.Section title={`Profiles (${filteredProfiles.length})`}>
        {filteredProfiles.map((profile) => {
          const isActive = state.currentStatus.activeProfileId === profile.id;
          const usage = state.usageByProfile[profile.id];

          return (
            <List.Item
              key={profile.id}
              title={profile.name}
              subtitle={profile.email || profile.accountId || profile.authMode}
              icon={
                isActive
                  ? { source: Icon.CheckCircle, tintColor: Color.Green }
                  : Icon.Folder
              }
              accessories={buildProfileAccessories(profile, usage, isActive)}
              detail={
                <List.Item.Detail
                  markdown={buildProfileMarkdown(profile, usage, isActive)}
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.TagList title="Status">
                        <List.Item.Detail.Metadata.TagList.Item
                          text={isActive ? "Active" : "Stored"}
                          color={isActive ? Color.Green : Color.SecondaryText}
                        />
                      </List.Item.Detail.Metadata.TagList>
                      <List.Item.Detail.Metadata.Label
                        title="Account ID"
                        text={profile.accountId || "-"}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Email"
                        text={profile.email || "-"}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Auth Mode"
                        text={profile.authMode || "-"}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Fingerprint"
                        text={profile.fingerprint}
                      />
                      <List.Item.Detail.Metadata.Separator />
                      <List.Item.Detail.Metadata.Label
                        title="Tracked 5H"
                        text={formatTrackedWindow(usage, "5h")}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Tracked 24H"
                        text={formatTrackedWindow(usage, "24h")}
                      />
                      <List.Item.Detail.Metadata.Separator />
                      <List.Item.Detail.Metadata.Label
                        title="Updated"
                        text={formatDate(profile.updatedAt)}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Created"
                        text={formatDate(profile.createdAt)}
                      />
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  <Action
                    title="切換到這個 Profile"
                    icon={Icon.Repeat}
                    onAction={() => handleSwitch(profile, reload)}
                  />
                  <Action
                    title="用目前 auth.json 覆寫這個 Profile"
                    icon={Icon.Download}
                    shortcut={{ modifiers: ["cmd"], key: "s" }}
                    onAction={() => handleUpdate(profile, reload)}
                  />
                  <Action.Push
                    title="新增目前帳號為 Profile"
                    icon={Icon.Plus}
                    shortcut={{ modifiers: ["cmd"], key: "n" }}
                    target={<CreateProfileForm onSaved={reload} />}
                  />
                  <Action.Push
                    title="重新命名 Profile"
                    icon={Icon.Pencil}
                    shortcut={{ modifiers: ["cmd"], key: "r" }}
                    target={
                      <RenameProfileForm profile={profile} onSaved={reload} />
                    }
                  />
                  <Action
                    title="刪除 Profile"
                    icon={Icon.Trash}
                    style={Action.Style.Destructive}
                    shortcut={{ modifiers: ["ctrl"], key: "x" }}
                    onAction={() => handleDelete(profile, reload)}
                  />
                  <Action
                    title="重新整理"
                    icon={Icon.ArrowClockwise}
                    onAction={reload}
                  />
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>
    </List>
  );
}

function CreateProfileForm(props: { onSaved: () => Promise<void> }) {
  const { pop } = useNavigation();
  const [nameError, setNameError] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(values: { name: string }) {
    if (!values.name.trim()) {
      setNameError("請輸入 profile 名稱。");
      return;
    }

    setIsSubmitting(true);

    try {
      await createProfileFromCurrent(values.name);
      await showToast({
        style: Toast.Style.Success,
        title: "Profile 已建立",
        message: "只儲存 auth.json，不會改動 sessions。",
      });
      await props.onSaved();
      pop();
    } catch (error) {
      await showFailure(error, "建立 profile 失敗");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Form
      isLoading={isSubmitting}
      navigationTitle="新增 Profile"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="建立 Profile" onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="name"
        title="名稱"
        placeholder="例如：work、personal、sandbox"
        error={nameError}
        onChange={(value) => {
          if (value.trim()) {
            setNameError(undefined);
          }
        }}
      />
      <Form.Description
        title="說明"
        text="會把目前的 ~/.codex/auth.json 複製到 profile store；切換時只覆蓋 auth.json，既有 sessions 保留不動。"
      />
    </Form>
  );
}

function RenameProfileForm(props: {
  profile: ProfileRecord;
  onSaved: () => Promise<void>;
}) {
  const { pop } = useNavigation();
  const [nameError, setNameError] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(values: { name: string }) {
    if (!values.name.trim()) {
      setNameError("請輸入 profile 名稱。");
      return;
    }

    setIsSubmitting(true);

    try {
      await renameProfile(props.profile.id, values.name);
      await showToast({
        style: Toast.Style.Success,
        title: "Profile 名稱已更新",
      });
      await props.onSaved();
      pop();
    } catch (error) {
      await showFailure(error, "重新命名失敗");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Form
      isLoading={isSubmitting}
      navigationTitle="重新命名 Profile"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="儲存名稱" onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="name"
        title="名稱"
        defaultValue={props.profile.name}
        error={nameError}
        onChange={(value) => {
          if (value.trim()) {
            setNameError(undefined);
          }
        }}
      />
    </Form>
  );
}

async function handleSwitch(
  profile: ProfileRecord,
  reload: () => Promise<void>,
) {
  const confirmed = await confirmAlert({
    title: `切換到 ${profile.name}`,
    message: "這會覆蓋 ~/.codex/auth.json，但不會動到 ~/.codex/sessions。",
    primaryAction: {
      title: "切換",
    },
  });

  if (!confirmed) {
    return;
  }

  try {
    await switchToProfile(profile.id);
    await showToast({
      style: Toast.Style.Success,
      title: "Profile 已切換",
      message: "新的 Codex 工作階段會使用這個 auth.json。",
    });
    await reload();
  } catch (error) {
    await showFailure(error, "切換 profile 失敗");
  }
}

async function handleUpdate(
  profile: ProfileRecord,
  reload: () => Promise<void>,
) {
  const confirmed = await confirmAlert({
    title: `覆寫 ${profile.name}`,
    message: "這會用目前的 ~/.codex/auth.json 取代已儲存的 profile 內容。",
    primaryAction: {
      title: "覆寫",
      style: Alert.ActionStyle.Destructive,
    },
  });

  if (!confirmed) {
    return;
  }

  try {
    await updateProfileFromCurrent(profile.id);
    await showToast({
      style: Toast.Style.Success,
      title: "Profile 已更新",
    });
    await reload();
  } catch (error) {
    await showFailure(error, "更新 profile 失敗");
  }
}

async function handleDelete(
  profile: ProfileRecord,
  reload: () => Promise<void>,
) {
  const confirmed = await confirmAlert({
    title: `刪除 ${profile.name}`,
    message:
      "只會刪除儲存的 profile 備份，不會刪掉目前 ~/.codex/auth.json 或任何 sessions。",
    primaryAction: {
      title: "刪除",
      style: Alert.ActionStyle.Destructive,
    },
  });

  if (!confirmed) {
    return;
  }

  try {
    await deleteProfile(profile.id);
    await showToast({
      style: Toast.Style.Success,
      title: "Profile 已刪除",
    });
    await reload();
  } catch (error) {
    await showFailure(error, "刪除 profile 失敗");
  }
}

function buildCurrentAccessories(
  currentStatus: CurrentAuthStatus,
): List.Item.Accessory[] {
  if (!currentStatus.authExists) {
    return [{ text: "Missing" }];
  }

  const accessories: List.Item.Accessory[] = [];
  if (currentStatus.authMode) {
    accessories.push({ tag: currentStatus.authMode });
  }
  if (currentStatus.activeProfileId) {
    accessories.push({
      icon: { source: Icon.CheckCircle, tintColor: Color.Green },
      tooltip: "Managed profile",
    });
  }

  return accessories;
}

function buildProfileAccessories(
  profile: ProfileRecord,
  usage: ProfileUsageSummary | undefined,
  isActive: boolean,
): List.Item.Accessory[] {
  const accessories: List.Item.Accessory[] = [];
  if (profile.authMode) {
    accessories.push({ tag: profile.authMode });
  }
  if (isActive) {
    accessories.push({
      text: "Active",
      icon: { source: Icon.CheckCircle, tintColor: Color.Green },
    });
  }
  if (usage?.tracked) {
    accessories.push({
      text: `5H ${formatCompactTokens(usage.windows["5h"].totalTokens)}`,
    });
    accessories.push({
      text: `24H ${formatCompactTokens(usage.windows["24h"].totalTokens)}`,
    });
  } else {
    accessories.push({ text: "Usage 未追蹤" });
  }
  return accessories;
}

function buildCurrentMarkdown(
  currentStatus: CurrentAuthStatus,
  usage: ProfileUsageSummary | undefined,
): string {
  if (!currentStatus.authExists) {
    return [
      "# Current Auth",
      "",
      "找不到 `~/.codex/auth.json`。",
      "",
      "先用 Codex 登入，之後就可以把目前帳號儲存成 profile 再切換。",
    ].join("\n");
  }

  return [
    "# Current Auth",
    "",
    `- Email: ${currentStatus.email || "-"}`,
    `- Account ID: ${currentStatus.accountId || "-"}`,
    `- Auth Mode: ${currentStatus.authMode || "-"}`,
    `- Fingerprint: ${currentStatus.fingerprint || "-"}`,
    `- Managed Profile: ${currentStatus.activeProfileId || "未對應"}`,
    "",
    "## Token Usage",
    "",
    ...buildUsageMarkdownLines(usage),
    "",
    "切換 profile 時只會覆蓋 `auth.json`，不會搬動或刪除任何 `sessions` 內容。",
  ].join("\n");
}

function buildProfileMarkdown(
  profile: ProfileRecord,
  usage: ProfileUsageSummary | undefined,
  isActive: boolean,
): string {
  return [
    `# ${profile.name}`,
    "",
    `- Status: ${isActive ? "Active" : "Stored"}`,
    `- Email: ${profile.email || "-"}`,
    `- Account ID: ${profile.accountId || "-"}`,
    `- Auth Mode: ${profile.authMode || "-"}`,
    `- Fingerprint: ${profile.fingerprint}`,
    "",
    "## Token Usage",
    "",
    ...buildUsageMarkdownLines(usage),
    "",
    "這個 profile 只包含 `auth.json` 的備份。切換後，既有 Codex sessions 仍保留在原本的 `~/.codex/sessions`。",
  ].join("\n");
}

async function showFailure(error: unknown, title: string) {
  await showToast({
    style: Toast.Style.Failure,
    title,
    message: error instanceof Error ? error.message : "發生未知錯誤",
  });
}

function formatDate(input: string): string {
  return new Intl.DateTimeFormat("zh-TW", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(input));
}

function buildUsageMarkdownLines(
  usage: ProfileUsageSummary | undefined,
): string[] {
  if (!usage?.tracked) {
    return [
      "- 尚未有可歸屬的 usage。",
      "- 先透過這個 extension 切換一次 profile，之後才會開始追蹤 `5H / 24H`。",
    ];
  }

  return [
    `- 5H: ${formatUsageWindowSummary(usage.windows["5h"])}`,
    `- 24H: ${formatUsageWindowSummary(usage.windows["24h"])}`,
    `- Tracking Since: ${usage.trackedSince ? formatDate(usage.trackedSince) : "-"}`,
    "- 只統計 extension 已追蹤到的切換事件後產生的 token，用量不會回填舊資料。",
  ];
}

function formatTrackedWindow(
  usage: ProfileUsageSummary | undefined,
  windowKey: "5h" | "24h",
): string {
  if (!usage?.tracked) {
    return "未追蹤";
  }

  return formatUsageWindowSummary(usage.windows[windowKey]);
}

function formatUsageWindowSummary(summary: {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  sessionCount: number;
}): string {
  return [
    `${formatCompactTokens(summary.totalTokens)} total`,
    `${formatCompactTokens(summary.inputTokens)} in`,
    `${formatCompactTokens(summary.outputTokens)} out`,
    `${formatCompactTokens(summary.reasoningOutputTokens)} reasoning`,
    `${summary.sessionCount} sessions`,
    `${formatCompactTokens(summary.cachedInputTokens)} cached`,
  ].join(" / ");
}

function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${trimTrailingZeros((value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1))}M`;
  }

  if (value >= 1_000) {
    return `${trimTrailingZeros((value / 1_000).toFixed(value >= 10_000 ? 0 : 1))}K`;
  }

  return `${value}`;
}

function trimTrailingZeros(input: string): string {
  return input.replace(/\.0$/, "");
}
