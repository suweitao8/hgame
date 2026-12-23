# HGame 资产数据库管理规范（SQLite）

所有共享美术、音频、角色、场景与模型资产统一由 **SQLite 资产数据库**管理，绝不把大体积二进制文件或散落的资产台账放进全局 Skill 目录。

## 1. 数据库位置与结构

- **SQLite 数据库路径**：`<HGame>/webasset/data/assets.db`
- **管理脚本**：
  - `webasset/scripts/assets-db.mjs`（`npm run assets:db`）
  - `webasset/scripts/assets-backup.mjs`（`npm run assets:backup`）
  - `scripts/lib-assets.mjs`（`npm run lib`）
  - `scripts/assets.mjs`（`npm run assets`，跨工程二进制 CAS 同步）
- **当前已纳管域（Domain）**：`audio`、`character`、`scene`（可扩展至 `vfx`、`model`、`material`、`ui` 等），自动记录文件相对路径、字节数、状态（`active` / `missing`）与 SHA-256 哈希。
- **快照备份**：通过 `npm run assets:backup` 输出到本机配置的备份目录（保留 DB 备份与内容去重资产快照）。

## 2. 标准操作流（查 → 用 → 入库 → 校验 → 备份）

### Step 1：开发前先查库（禁止盲扫目录或重复造轮子）

```powershell
# 查看数据库概览与各域统计
npm --prefix "$HOME\Desktop\HGame" run assets:db -- status

# 按关键词/域/扩展名检索 SQLite 资产表
npm --prefix "$HOME\Desktop\HGame" run assets:db -- search <关键词> --domain <audio|character|scene> --limit 30

# 查可一键复用的共享库（SFX / BGM / 角色 / 场景）
npm --prefix "$HOME\Desktop\HGame" run lib -- stats
npm --prefix "$HOME\Desktop\HGame" run lib -- search <关键词> --type <sfx|music|stream|character|scene|all>
```

### Step 2：一键带依赖导入目标游戏

```powershell
npm --prefix "$HOME\Desktop\HGame" run lib -- use <type> <id> --game "<game-dir>"
# 预览不写入：追加 --dry-run
```

### Step 3：新增/修改/淘汰资产后同步入库

```powershell
# 增量扫描并写入 SQLite（仅哈希变更文件）
npm --prefix "$HOME\Desktop\HGame" run assets:db -- sync

# 必要时强制重算全量哈希
npm --prefix "$HOME\Desktop\HGame" run assets:db -- sync --rehash
```

### Step 4：交付前校验一致性

```powershell
# 快速校验（检查磁盘文件存在性与字节数）
npm --prefix "$HOME\Desktop\HGame" run assets:db -- verify

# 深度校验（校验全量 SHA-256）
npm --prefix "$HOME\Desktop\HGame" run assets:db -- verify --deep
```

### Step 5：定期/重大变更后备份

```powershell
npm --prefix "$HOME\Desktop\HGame" run assets:backup
```

## 3. 资产数据库管理铁律

1. **单一事实源**：SQLite `assets.db` 是资产台账的唯一事实源；需要 JSON 给外部脚本消费时，通过 `npm run assets:db -- export-json` 导出快照，不手改派生 JSON。
2. **禁止裸存与失联**：新制作的角色立绘/高模、通用音效/BGM、场景贴图进入 WebAsset 后，必须在同一轮任务内跑 `assets:db -- sync`；清理废弃文件后也必须 `sync` 让状态准确反映。
3. **跨工程二进制同步用 CAS**：游戏项目间共享大资产使用 `npm run assets -- push|pull|verify "<game-dir>"`，避免把未追踪的重复大文件塞进 Git 或 Skill 目录。
4. **私有素材库隔离**：第三方商用授权未确认的本机素材库（如 Unreal/Unity 导出或 PBR 材质库）仅在数据库/本机记录索引，绝不复制进公开游戏仓库或技能目录。
