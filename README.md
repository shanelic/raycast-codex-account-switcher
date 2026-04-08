# raycast-codex-account-switcher

一個 Raycast extension，用 profile 的方式切換 `~/.codex/auth.json`，同時保留既有的 Codex sessions。

## 功能

- 把目前 `~/.codex/auth.json` 存成 profile
- 在多個 profile 之間切換
- 重新命名、更新、刪除已儲存 profile
- 切換時只覆蓋 `auth.json`，不碰 `~/.codex/sessions`

## 本地開發

```bash
bun install
bun run typecheck
```

如果本機已安裝 Raycast CLI，也可以再執行：

```bash
bun run dev
```

## 預設資料位置

- Codex 設定目錄：`~/.codex`
- Profile 儲存目錄：`~/.codex-profile-switcher`

兩個路徑都可以在 Raycast extension preferences 裡調整。
