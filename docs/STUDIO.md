# Studio —— 個人內容與知識管理（選用模組）

以「內容專案」為中心：一個主題底下管理部落格、Facebook、Instagram、Threads、電子報、影片腳本等版本，
並保留草稿、自動儲存紀錄、命名版本與正式版。收集 → 整理 → 構思 → 撰寫 → 編輯 → 待發布 → 已發布 → 封存。

## 組成

| 層 | 位置 | 說明 |
|---|---|---|
| 後端 | `packages/studio/`（Python） | models、`/api/v1/studio/*` blueprint、migration 鏈 `alembic_version_studio` |
| 前端 | `packages/studio/src/`（`@ows/studio`） | 七個頁面、API client、`studioNav`、`StudioSearchButton`（⌘K） |
| 站台掛載 | `sites/Polaris_Parent/frontend/src/app/admin/studio/*/page.tsx` | 一行 re-export |

資料表十張，全部 `studio_` 前綴、落在 BLOG schema（與 core 表同 schema，靠前綴區分，不需新增 schema 環境變數）：
`studio_projects` `studio_documents` `studio_revisions` `studio_cards` `studio_card_refs` `studio_card_links`
`studio_inbox_items` `studio_sources` `studio_tags` `studio_taggings`。

## 啟用

1. 後端 config `STUDIO_ENABLED = True`（Polaris 已預設開；其他站台預設關）。
2. 跑 migration 鏈（順序：core → commerce → **studio** → 站台）：
   ```bash
   flask --app "sites.<站>.backend.app:app" db upgrade -d packages/studio/migrations
   ```
   `0002` 會嘗試 `CREATE EXTENSION pg_trgm` 建全域搜尋的 GIN 索引；無權限時只印警告，搜尋退化為全表 ILIKE。
3. 前端 `app/admin/layout.tsx`（labeled 外殼：頂列 + 文字標籤分組側欄 + 深淺色切換）：
   ```tsx
   import { PLATFORM_NAV } from '@ows/admin-app';
   import { studioNavGroups, StudioSearchBar, QuickCollectButton } from '@ows/studio';
   configureAdminApp({
     shell: 'labeled', productName: '…', homePath: '/admin/studio/today',
     globalSearch: <StudioSearchBar />, quickAction: <QuickCollectButton />,
     navGroups: [...studioNavGroups, { label: '平台後台', collapsible: true, defaultCollapsed: true, items: [...PLATFORM_NAV] }],
   });
   ```
   仍用舊的圖示長條外殼（`shell` 未設）時改成：`extraNav: [...studioNav], globalSearch: <StudioSearchButton />`。
   深色模式靠外殼根節點的 `dark` class，站台 Tailwind 需 `darkMode: 'class'`。
4. 權限：`studio.read` / `studio.write`。admin 角色自動擁有；editor 角色在 `rbac_seed.ROLE_DEFS` 已加入。

## 部落格文件與 contents 的關係

- blog 平台的文件 1:1 綁定 `contents` 一列（`studio_documents.content_id` unique）。建立時可綁既有文章或新建草稿文章。
- `studio_documents.body` 是**工作草稿**。自動儲存只寫草稿與 `studio_revisions(kind='autosave')`，**不碰 contents**。
- 「儲存到文章」／「立即發布文章」（`POST /documents/<id>/sync-to-content`）才把標題與內文寫進 contents，並呼叫既有的快取失效與 ISR revalidate。發布時額外寫一筆 `kind='published'` 的版本。
- 文章在文章管理頁被改過時，工作區會提示「從文章載入」（判斷依據：`attributes.content_synced_at`）。
- SEO、分類、公開標籤、封面仍在文章管理頁設定；工作區提供連結。

## 版本

- `autosave`：前端停止輸入 2 秒或最多 30 秒送一次；每份文件保留最近 30 筆。
- `named`：使用者命名；幫 autosave 命名會升格為 named（不再修剪）。
- `published`：發布時自動快照。
- 還原任何版本前，會先把現況存成一筆 named 備份。

## 標籤

Studio 的標籤（`studio_tags`）與公開站的 `blog.tags` 分離：前者是個人整理用的扁平標籤，可重新命名與合併；
後者是文章的公開分類標籤。

## 知識卡片類型（可設定）

`/admin/studio/card-kinds`（知識卡片頁篩選列右側的齒輪）管理類型：名稱、顏色、順序、啟用／停用、新增、刪除。
存在 core `settings` 表 `studio_card_kinds`（JSON），沒有設定時用預設五種（`packages/studio/card_kinds.py`）。
- 卡片存的是類型**代碼**（建立後固定），名稱與顏色隨時可改。
- 仍有卡片在用的類型不能刪，只能停用；停用後不出現在選單，既有卡片保留原類型。
- API：`GET/PUT /studio/card-kinds`（整組覆寫）。前端快取在 `src/cardKinds.ts` 的 `useCardKinds()`。

## 集數矩陣（Episode Matrix）

適合高頻多語多平台節目製作（例如親紫之間每週 3 集 Podcast、由繁中母稿衍生多語言 × 多平台 × 多槽位貼文）。
一個內容專案（`StudioProject`）對應一集節目，將該集所有衍生文件組織成「列＝平台＋槽位（slot）、欄＝語言」的矩陣，
取代原本單純的扁平清單。

- **免資料庫 Migration**：不新增資料表或欄位。設定存在 core `settings` 表的 `studio_episode_matrix`（JSON）；
  集數代碼、目標週次、目標發布時間、槽位編號、負責人覆寫與外部音檔／影片連結全部存於既有的 `studio_projects.attributes`
  與 `studio_documents.attributes` JSONB 欄位。
- **完全向後相容**：當 `studio_episode_matrix` 未設定或 `enabled: false` 時，所有既有 Studio API（含 `GET /projects`、
  文件語言驗證、Bot API）與今天頁行為維持不變，不影響未啟用的站台（如 Claire、Happy_Wu）。
- **平台擴充**：`constants.PLATFORMS` 新增 `podcast`、`youtube`（既有 7 個平台順序不變）。
  音檔／影片檔案不存入 Studio，僅記錄外部連結與狀態。

### 前端介面與啟用方式

- **設定頁**：`/admin/studio/episode-matrix`（`packages/studio/src/pages/episode-matrix.tsx`，可從「內容專案」頁側欄右上方的「集數矩陣設定」連結進入；Polaris 與 Happy_Wu 皆已掛載路由）。支援啟用開關、母稿語言、語言與負責人表格、平台與槽位（1–5）、語言×平台勾選格與進階 JSON 編輯。
- **專案列表與詳情矩陣**：啟用後，「內容專案」列表顯示集數代碼、目標週次、進度條與逾期紅點，並提供本週／下週篩選；專案詳情頁於既有文件清單上方顯示「集數排程與母稿」（含 Podcast 母稿焦點）、「外部連結」面板（`LinksEditor.tsx`）、「多語多平台矩陣」（`EpisodeMatrix.tsx`，含「套用週更範本」預覽確認、語言／負責人篩選與單一文件中繼資料彈窗）以及「其他文件」。
- **今天頁週次總覽**：啟用後，「今天」頁最上方顯示「本週集數」卡片與依類型分組的「例外清單」（`WeeklyEpisodesPanel.tsx`），支援上週／本週／下週切換與負責人／語言篩選。

#### 親紫之間（Polaris）啟用步驟

1. 進入「內容專案」，點擊「**集數矩陣設定**」（或直接開啟 `/admin/studio/episode-matrix`）。
2. 點擊右上角「**載入週更 Podcast 範本**」（此時僅載入至表單，尚未儲存）。
3. 依序填入各語言的**負責人**（並可視需要調整各語言啟用平台或槽位數）。
4. 點擊「**儲存**」（呼叫 `PUT /api/v1/studio/episode-matrix/config`）即完成啟用；不會在任何站台自動套用。
5. 從設定中移除語言或平台**絕不刪除既有文件**，既有文件仍保留並顯示於矩陣回應的 `extra_documents`（「其他文件」）中。

#### Polaris（親紫之間）範例設定（`studio_episode_matrix`，對應 `PODCAST_WEEKLY_PRESET`）

```json
{
  "enabled": true,
  "master_language": "zh-TW",
  "episode_code_format": "EP{year}-W{week:02d}-{seq:02d}",
  "languages": [
    {"code": "zh-TW", "label": "繁中", "owner": "", "active": true},
    {"code": "zh-CN", "label": "簡中", "owner": "", "active": true},
    {"code": "en", "label": "英文", "owner": "", "active": true},
    {"code": "ja", "label": "日文", "owner": "", "active": true},
    {"code": "ko", "label": "韓文", "owner": "", "active": true},
    {"code": "es", "label": "西班牙文", "owner": "", "active": true},
    {"code": "nb", "label": "挪威文", "owner": "", "active": true},
    {"code": "fr", "label": "法文", "owner": "", "active": true},
    {"code": "de", "label": "德文", "owner": "", "active": true},
    {"code": "ru", "label": "俄文", "owner": "", "active": true},
    {"code": "vi", "label": "越南文", "owner": "", "active": true}
  ],
  "platforms": [
    {"code": "blog", "label": "部落格", "slots": 1, "lead_days": 0},
    {"code": "podcast", "label": "Podcast", "slots": 1, "lead_days": 0},
    {"code": "youtube", "label": "YouTube", "slots": 1, "lead_days": 0},
    {"code": "facebook", "label": "Facebook", "slots": 3, "lead_days": 0},
    {"code": "instagram", "label": "Instagram", "slots": 3, "lead_days": 0},
    {"code": "threads", "label": "Threads", "slots": 3, "lead_days": 0},
    {"code": "newsletter", "label": "電子報", "slots": 1, "lead_days": 0}
  ],
  "language_platforms": {
    "zh-TW": ["blog", "podcast", "youtube", "facebook", "instagram", "threads", "newsletter"],
    "zh-CN": ["blog", "youtube", "facebook", "instagram", "threads", "newsletter"],
    "en": ["blog", "youtube", "facebook", "instagram", "threads", "newsletter"],
    "ja": ["blog", "youtube", "facebook", "instagram", "threads", "newsletter"],
    "ko": ["blog", "youtube", "facebook", "instagram", "threads", "newsletter"],
    "es": ["blog", "youtube", "facebook", "instagram", "threads", "newsletter"],
    "nb": ["blog", "youtube", "facebook", "instagram", "threads", "newsletter"],
    "fr": ["blog", "youtube", "facebook", "instagram", "threads", "newsletter"],
    "de": ["blog", "youtube", "facebook", "instagram", "threads", "newsletter"],
    "ru": ["blog", "youtube", "facebook", "instagram", "threads", "newsletter"],
    "vi": ["blog", "youtube", "facebook", "instagram", "threads", "newsletter"]
  },
  "link_types": ["podcast_host", "youtube", "drive", "audio_master", "video_master", "other"]
}
```

### 外部連結模型（`attributes.links`）

專案與文件皆可透過白名單 `PATCH /projects/<id>/meta`、`PATCH /documents/<id>/meta` 管理外部連結（上限 50 筆）：
- 欄位：`id`（未給時由伺服器產生 uuid4 hex）、`type`（須在 `link_types` 內）、`label`（≤60 字）、
  `url`（僅允許 `http://` / `https://` 且含主機名稱，≤500 字，拒絕 `javascript:` / `data:`）、
  `language`（`'all'` 或已設定語言代碼）、`status`（`draft` / `ready` / `published` / `broken`）、
  `note`（≤200 字）、`updated_at`（新增或欄位變更時由伺服器寫入 UTC ISO 時間）。
- 既有 `PUT /documents/<id>` 維持拒絕直接覆寫 `attributes`。

### 儲存格徽章（Badges）與週次異常

後端於 `GET /projects/<id>/matrix` 即時計算每份文件的徽章：
- `review_pending`：`attributes.translation_review_pending` 為真。
- `overdue`：目標發布時間（`attributes.target_publish_at` 優先，否則 `scheduled_at`）已過且尚未發布／封存。
- `missing_link`：已發布但缺連結 —— 社群／部落格／電子報檢查 `published_url`；`podcast` 檢查文件或專案連結是否有 `podcast_host`；`youtube` 檢查是否有 `youtube` 連結。
- `source_changed`：母稿內容指紋與 `source_fingerprint` 不一致。

`GET /episodes/week?week=YYYY-Www&owner=&language=` 彙整當週集數（依 `target_week` 或台灣時區 `target_publish_at` 歸類）與異常清單
（`overdue`、`due_soon_unscheduled`〔72 小時內到期且未排程／發布〕、`missing_link`、`review_pending`），支援依負責人與語言篩選。

### 批次套用模板與冪等性（`apply-template`）

`POST /projects/<id>/matrix/apply-template`（支援 `languages`、`platforms` 子集與 `dry_run: true`）：
- **冪等**：以 `(platform, language, slot)` 判斷是否已存在；重複呼叫第二次會建立 0 筆，不產生重複文件。
- **work_id 分組與翻譯連結**：同一 `(platform, slot)` 的各語言共用母稿的 `work_id`；非母稿文件比照 `languages.py` 寫入 `translation_source_id`、`source_fingerprint` 與 `translation_review_pending: true`。
- **嚴格保護官網 `contents`**：絕不批次建立多語 blog 翻譯（回報為 `skipped_blog_translation`）。僅在請求明確帶 `platforms` 包含 `"blog"` 且母稿 blog 尚不存在時，重用既有的 `create_document` 路徑建立單一母稿草稿文章；多語 blog 翻譯仍走既有 `languages.py` 流程。
- **非 blog 語言規則**：矩陣啟用時，非 blog 平台允許使用矩陣啟用的語言（即使不在站台公開 i18n 語言中）；blog 平台永遠維持僅限站台啟用的 i18n 語言。

## 工作佇列

`/admin/studio/workspace`（未帶 `?doc=<id>` 時）為跨專案的唯讀工作佇列，用來集中檢視並篩選待處理的各平台文件；點擊任一列仍以 `/admin/studio/workspace?doc=<id>` 開啟既有文件編輯器。

- **後端端點**：`GET /api/v1/studio/work-queue`（`studio.read`，唯讀、不回傳 `body`、免 DB migration）。
- **篩選參數**：
  - `language`（可重複或逗號分隔）、`platform`（逗號分隔，驗證於 `PLATFORMS`）、`stage`（逗號分隔，驗證於 `STAGES`）。
  - `review_pending=1`：僅列出 `attributes.translation_review_pending` 為真的待校對文件。
  - `q`：不分大小寫搜尋文件標題或專案標題（已跳脫 LIKE 萬用字元）。
  - `from` / `to`（`YYYY-MM-DD`，依台北時區 UTC+8 含頭尾篩選）：比對有效到期時間（`doc.attributes.target_publish_at` → `doc.scheduled_at` → `project.attributes.target_publish_at`）；僅在指定日期篩選時排除無到期日的文件。
  - `include_archived`（預設 `0`，排除封存專案與封存文件；設為 `1` 時納入）。
  - `page` / `per_page`（預設 50，上限 100）。
- **排序與持久化**：依有效到期時間升冪（無到期日排最後），再依 `updated_at` 降冪。前端將語言／平台／狀態／日期範圍／含封存專案篩選持久化於 `localStorage`（`ows-studio-queue-filter`，不持久化搜尋字），預設顯示除「已發布」與「封存」外的進行中階段。

## 專案資料夾與側欄專案樹

將內容專案清單從「內容專案頁中間欄」移到後台左側導覽欄的「內容專案」項目下方（`ProjectTreeNav`），支援多層巢狀資料夾與拖曳整理，讓專案詳情與集數矩陣享有全寬畫面。

- **免資料庫 Migration**：資料夾樹以 JSON 存在 core `settings` 表的 `studio_project_folders`（`packages/studio/project_folders.py`），格式為 `{version: int, folders: [{id, name, parent_id, order}]}`。專案歸屬存於既有 `studio_projects.attributes` 的 `folder_id`（`null` 表示根目錄／未分類）與 `folder_order`（`0..100000`）。
- **規則與安全**：
  - 資料夾 `id` 由伺服器產生（`uuid4().hex`）；名稱去除前後空白後限 `1..60` 字元。
  - 巢狀深度上限 **8 層**（根層資料夾深度為 1）；禁止將資料夾移至自己或子孫資料夾底下（循環拒絕）。
  - 刪除資料夾時，其直接子資料夾與底下的專案皆會自動移至該資料夾的上一層（刪除根資料夾則移至根目錄／未分類）。
  - **樂觀並發控制**：所有變更 API 可帶 `base_version`；若與目前 `version` 不符，回傳 `409`（`資料夾已被其他人修改，請重新整理`）。每次成功變更皆會遞增 `version`。
  - 所有請求主體拒絕未知欄位（`422`）。
- **API 端點**（`packages/studio/api/folders.py` 與 `projects.py`）：
  - `GET /api/v1/studio/project-folders`（`studio.read`）：取得 `{version, folders}`。
  - `POST /api/v1/studio/project-folders`（`studio.write`）：建立資料夾 `{name, parent_id?, base_version?}`。
  - `PATCH /api/v1/studio/project-folders/<fid>`（`studio.write`）：重新命名／移動／調整排序 `{name?, parent_id?, order?, base_version?}`。
  - `DELETE /api/v1/studio/project-folders/<fid>`（`studio.write`）：刪除資料夾 `{base_version?}` 並上移子項目。
  - `POST /api/v1/studio/project-folders/move-projects`（`studio.write`）：批次移動專案 `{project_ids, folder_id, base_version?}`。
  - `PATCH /api/v1/studio/projects/<id>/meta`（`studio.write`）：白名單擴充支援 `folder_id`（須為 `null` 或既有資料夾 ID）與 `folder_order`（`0..100000`），即使集數矩陣停用亦可寫入。
  - `GET /api/v1/studio/projects?compact=1`（`studio.read`）：輕量模式，一次回傳全部非封存（或 `include_archived=1`）專案之 `{id, title, stage, updated_at, episode_code, target_week, target_publish_at, folder_id, folder_order, progress?}`（無 N+1 查詢）；既有預設分頁回應維持不變。
- **前端介面**：
  - `@ows/admin-app` 的 `AdminNavItem.panel` 提供通用子面板擴充點，並讓 labeled 側欄右側邊緣可拖曳調整寬度（`200px–480px`，雙擊重設，持久化於 `ows-admin-sidebar-width`）。
  - `@ows/studio` 的 `ProjectTreeNav` 掛載於 `studioNavGroups` 的「內容專案」下，支援搜尋（標題／集數代碼）、流程／階段篩選、全部／本週／下週篩選、含封存切換、集數矩陣設定捷徑、建立專案／資料夾、獨立捲動與底部拖曳調整高度（`ows-studio-tree-height`）、資料夾展開狀態記憶（`ows-studio-tree-expanded`）、右鍵／選單操作與原生 HTML5 拖曳整理。未建立任何資料夾時自動以扁平清單顯示，向後相容。

## 今天頁的五步流程列

前端 `FLOW_STEPS`（`packages/studio/src/constants.ts`）與後端 `constants.FLOW_STEPS` 是同一份對應：
捕捉＝`collect`（數字含收集箱待整理）、整理＝`organize`+`ideate`、寫作＝`write`+`edit`、
改編＝有任何非 blog 版本的專案、發布＝`scheduled`+`published`。點任一步 → `/admin/studio/projects?flow=<step>`。

## 本機後台直接連正式庫（單一資料來源）

本機與 Railway 之間**不做同步**。要在本機後台寫正式資料，用 `railway run` 把正式服務的環境變數注入本機後端（密碼不落地）：

```powershell
railway link -p graceful-dream -e production -s polaris-backend   # 一次性
railway run -- python scripts/dev_on_prod.py                       # 本機後端連正式庫，port 5000
railway run -- python scripts/dev_on_prod.py --check               # 只印連到哪
railway run -- python scripts/dev_on_prod.py --upgrade packages/studio/migrations   # 對正式庫跑某條鏈
```

腳本只覆蓋三樣：`FLASK_CONFIG=development`（本機 http 才登得進）、`CORS_ORIGINS` 改 localhost、`OWS_IDENTITY_MODE=external`
（正式庫 `blog.users` 是 view，FK 要指 `account.app_users`）。前端不用改，照常 `npm run dev:polaris`。
本機的 `db_pcount_v3` 只留作 migration 驗證（[[local-first-db-workflow]]）。

正式庫已知限制（帳號 `blog_app` 是受限角色，2026-09-16 跑 studio 鏈時確認）：
- 沒有 `media_lib` schema 的 USAGE / REFERENCES → `studio_inbox_items.file_id`、`studio_sources.file_id` 在正式庫**沒有外鍵**（migration 會自動略過並印提示）。
- 不能 `CREATE EXTENSION pg_trgm` → 正式庫沒有 trgm 索引，全域搜尋走全表 ILIKE。
- 要補上：以 superuser 執行 `GRANT USAGE ON SCHEMA media_lib TO blog_app; GRANT REFERENCES ON media_lib.files TO blog_app; CREATE EXTENSION pg_trgm;`，
  再 `--upgrade` 前先 `flask db downgrade -d packages/studio/migrations 0001_studio_baseline` 讓 0002 重跑。

## 驗證

- `python scripts/check_schema_drift.py --site Polaris_Parent`：四條鏈從零跑完、與 models 一致。
- `npx tsc --noEmit -p packages/studio/tsconfig.json`。
- Claire（未啟用）啟動後 `/api/v1/studio/*` 不存在、`studio.*` 權限未登記。
