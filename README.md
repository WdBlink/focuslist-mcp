<h1 align="center">
  <img src="docs/readme-assets/logo.svg" width="32" height="32" alt="focuslist-mcp logo" align="top">
  focuslist-mcp
</h1>

<p align="center">让 Claude Code、Codex 等 MCP 宿主直接读写「专注清单」（Focus To-Do）里的任务、子任务、清单、标签和日历时间块。</p>

<p align="center">
  <img src="https://img.shields.io/badge/node-%E2%89%A522-5FA04E" alt="Node.js 22 或更新">
  <img src="https://img.shields.io/badge/platform-macOS-lightgrey" alt="macOS">
  <img src="https://img.shields.io/badge/MCP-stdio-3B82F6" alt="MCP stdio">
</p>

工具走应用自己的云同步接口（`https://www.focustodo.net/v64/sync`）：不读本机应用数据，不需要应用在运行，写入会随账号同步到应用和其他设备。

> 非官方工具，与专注清单 / Focus To-Do 官方无关。它依赖应用私有的同步接口，接口没有公开文档；协议细节和证据见 [docs/PROTOCOL.md](docs/PROTOCOL.md)。安装时需要把账号密码存进本机 macOS Keychain。

## 前提条件

- macOS。凭据通过 `security` 命令读写 macOS Keychain，其他系统没有这个命令。
- Node.js 22 或更新。
- 一个专注清单账号。

## 安装

```bash
git clone https://github.com/WdBlink/focuslist-mcp.git
cd focuslist-mcp
npm ci
bin/set-credentials.sh
```

[`bin/set-credentials.sh`](bin/set-credentials.sh) 会提示输入账号和密码（密码不回显），把它们存进 Keychain，不会打印密码内容。

## 接入宿主

把 `/绝对路径/focuslist-mcp` 换成克隆后的实际路径。

Claude Code：

```bash
claude mcp add --scope user focuslist -- node /绝对路径/focuslist-mcp/src/server.mjs
```

Codex：

```bash
codex mcp add focuslist -- node /绝对路径/focuslist-mcp/src/server.mjs
```

其他 MCP 宿主（`mcp.json`）：

```json
{
  "mcpServers": {
    "focuslist": {
      "command": "node",
      "args": ["/绝对路径/focuslist-mcp/src/server.mjs"]
    }
  }
}
```

Codex 的 `~/.codex/config.toml` 等价写法：

```toml
[mcp_servers.focuslist]
command = "node"
args = ["/绝对路径/focuslist-mcp/src/server.mjs"]
```

接入后重启会话。服务器以只读模式启动，可以直接问宿主"列出我今天的待办"；要写入，需要先调用 `set_write_mode(enabled=true)`，或用 `FOCUSLIST_WRITE=1` 启动。

### 卸载

```bash
claude mcp remove focuslist      # Codex 用 codex mcp remove focuslist
security delete-generic-password -s focuslist-mcp-account -a focuslist-mcp
security delete-generic-password -s focuslist-mcp -a "你的账号"
rm -rf /绝对路径/focuslist-mcp   # 连同 state/ 和 backups/ 一起删除
```

## 用法

接入后用自然语言让宿主做事，宿主自己选工具。下面是示意，实际措辞随宿主和模型而变：

- "列出我今天的待办，按截止时间排序。"
- "把"报销单"的截止时间改到 12 月 8 日，备注写上"已提交发票，等财务审核"。"
- "下午 1 点到 3 点我有事，帮我重新排今天的时间块。"
- "新建任务"周报"，放"工作"清单，预计 2 个番茄。"

读操作随时可用。写操作要先打开写入模式；想先看会改什么，可以要求宿主用 `dryRun: true` 预演。

## 工作方式

专注清单的 macOS 应用（7.3 版）没有公开 API，也没有 URL scheme、Shortcuts 或 AppleScript 接口，这是检查应用包得到的结论，证据在 [docs/PROTOCOL.md](docs/PROTOCOL.md)。所以这个工具登录你的账号，走应用自己的云同步接口读写数据。效果和在应用里操作一样，会同步到所有设备。

## 能力

共 23 个工具。读工具没有副作用。写工具会修改账号数据并同步到所有设备，每次写入前在 `backups/` 留一份全量备份。

| 工具 | 作用 | 必需参数 | 副作用 |
| --- | --- | --- | --- |
| `status` | 账号、写入模式、任务统计 | 无 | 只读 |
| `list_projects` | 清单及未完成/已完成任务数，第一项是内置的"任务"列表 | 无 | 只读 |
| `list_tasks` | 按清单、状态、关键词、优先级、截止时间筛选和排序 | 无 | 只读 |
| `get_task` | 单个任务，含子任务和番茄统计 | `taskId` | 只读 |
| `list_tags` | 标签及引用它的任务数 | 无 | 只读 |
| `list_schedules` | 时间窗内的日历时间块，默认今天 | 无 | 只读 |
| `create_task` | 新建任务 | `name` | 写入账号 |
| `update_task` | 改任务字段，只动传入的字段 | `taskId` | 写入账号 |
| `complete_task` | 完成任务；重复任务会生成下一次 | `taskId` | 写入账号 |
| `uncomplete_task` | 取消完成 | `taskId` | 写入账号 |
| `delete_task` | 删除任务，连同子任务和番茄记录 | `taskId` | 写入账号，应用里不可撤销 |
| `create_subtask` | 新建子任务 | `taskId`、`name` | 写入账号 |
| `update_subtask` | 子任务改名、改完成状态、改顺序 | `subtaskId` | 写入账号 |
| `delete_subtask` | 删除子任务 | `subtaskId` | 写入账号 |
| `create_project` | 新建清单，可放进文件夹 | `name` | 写入账号 |
| `update_project` | 清单改名、改色、换文件夹、改顺序 | `projectId` | 写入账号 |
| `delete_project` | 删除清单，默认同时隐藏其中的任务 | `projectId` | 写入账号 |
| `create_tag` | 新建标签 | `name` | 写入账号 |
| `update_tag` | 标签改名、改色、改顺序 | `tagId` | 写入账号 |
| `delete_tag` | 删除标签，默认同时从所有任务里摘掉它 | `tagId` | 写入账号 |
| `create_schedule` | 给任务占用一段日历时间 | `taskId`、`start`、`end` | 写入账号 |
| `delete_schedule` | 删除时间块，不动任务 | `scheduleId` | 写入账号 |
| `set_write_mode` | 打开或关闭写入 | `enabled` | 只改本次会话的开关 |

### 参数写法

- **时间**：毫秒时间戳、ISO 8601 日期时间，或 `YYYY-MM-DD`（按当天 23:59:59.999 本地时间处理）；`0` 或空串表示清除。
- **优先级**：`0-3`，或 `none` / `low` / `medium` / `high`。
- **标签**：`create_task` 和 `update_task` 收标签名或 id。标签不存在时默认报错，`createMissingTags: true` 才会新建。
- **清单**：不传 `projectId` / `projectName` 时用账号的默认清单；没有默认清单就放进内置的"任务"列表（`id-task-tasks`），应用里不属于任何清单的任务都在那里。

## 调用示例

下面两段的字段结构取自实际执行结果；为不暴露账号数据，名称、id 和数值都换成了占位值。

`create_task` 的预演（`dryRun: true`）只返回将要推送的记录，不写账号。

请求：

```json
{
  "name": "create_task",
  "arguments": {
    "name": "示例任务",
    "deadline": "2026-12-31",
    "remark": "示例备注",
    "priority": "high",
    "estimatePomoNum": 2,
    "tags": ["示例标签"],
    "createMissingTags": true,
    "dryRun": true
  }
}
```

返回：

```json
{
  "ok": true,
  "action": "create_task",
  "dryRun": true,
  "wouldPush": { "tasks": 1, "projects": 1 },
  "preview": [
    {
      "collection": "tasks",
      "id": "00000000-0000-4000-8000-000000000001",
      "fields": {
        "name": "示例任务",
        "projectId": "id-task-tasks",
        "state": 0,
        "isFinished": false
      }
    },
    {
      "collection": "projects",
      "id": "00000000-0000-4000-8000-000000000002",
      "fields": { "name": "示例标签", "type": 3000, "state": 0 }
    }
  ]
}
```

`list_tasks`（`limit: 1`）返回的任务结构：

```json
{
  "total": 12,
  "offset": 0,
  "limit": 1,
  "tasks": [
    {
      "id": "00000000-0000-4000-8000-000000000001",
      "name": "示例任务",
      "projectId": "00000000-0000-4000-8000-000000000009",
      "projectName": "示例清单",
      "deleted": false,
      "finished": false,
      "finishedAt": null,
      "createdAt": "2026-12-08T01:31:43.442Z",
      "deadline": "2026-12-08T15:59:59.999Z",
      "reminderAt": "2026-12-08T04:30:00.000Z",
      "priority": 0,
      "priorityLabel": "none",
      "estimatePomoNum": 0,
      "actualPomoNum": 0,
      "pomodoroInterval": 1800,
      "remark": "示例备注",
      "tags": ["00000000-0000-4000-8000-00000000000A"],
      "tagNames": ["示例标签"],
      "repeat": null,
      "order": -820000,
      "hasSubtask": false,
      "subtasks": []
    }
  ]
}
```

## 默认字段约定

服务器启动时通过 MCP `instructions` 告诉模型这样填字段（英文原文在 [src/server.mjs](src/server.mjs)）。这是作者本人的用法，属于默认行为，不是硬性规则：

- **备注（`remark`）**：任务的背景和当前进度，一两句话。
- **番茄（`estimatePomoNum` × `pomodoroInterval`）**：预期时间；`pomodoroInterval` 是每个番茄的秒数。
- **标签（`tags`）**：用于以后的数据分析。优先用已有标签，确实没有合适的再新建。
- **清单（`projectId`）**：任务归到清单；不属于任何清单的放内置的"任务"列表。

不认同这套约定的话，改 `src/server.mjs` 里的 `instructions` 即可。

## 权限与副作用

| 行为 | 细节 |
| --- | --- |
| 联网 | 只访问 `https://www.focustodo.net/`：登录 `v63/user/login`、同步 `v64/sync` |
| 读本机 | macOS Keychain 两项：`focuslist-mcp-account`（账号名）和 `focuslist-mcp`（密码） |
| 写本机 | `state/` 和 `backups/` 里的文件，目录权限 700，文件权限 600 |
| 改外部状态 | 写入直接改账号数据，同步到所有登录设备 |
| 不做 | 不读本机应用数据库，不启动应用，不改应用设置 |

`state/` 和 `backups/` 默认在仓库根目录下，内容是：

| 路径 | 内容 |
| --- | --- |
| `state/session.json` | 登录 cookie 和账号名 |
| `state/client.json` | 客户端 id |
| `state/idempotency.json` | 幂等键到记录 id 的映射，30 天后过期 |
| `backups/*.json` | 每次写入前的全量数据，保留最近 20 份 |

## 写入保护

1. **默认只读。** 服务启动时写入是关闭的，要先调 `set_write_mode(enabled=true)`，或用环境变量 `FOCUSLIST_WRITE=1` 启动。
2. **dryRun。** 每个写工具都接受 `dryRun: true`，只返回将要推送的内容，不写数据。
3. **幂等键。** `create_task` 和 `create_subtask` 接受 `idempotencyKey`；重复调用返回第一次创建的记录，不会产生重复任务。
4. **写前备份。** 每次写入前把完整数据集存到 `backups/`。
5. **回读校验。** 推送后再拉一次，逐字段比对；不一致时返回错误并列出差异。

## 安全

- 密码只存在 macOS Keychain，不写进仓库里的任何文件；服务器日志只写到 stderr，不打印密码和 cookie。
- `state/` 和 `backups/` 含账号数据和会话 cookie，已写进 [.gitignore](.gitignore)，不要提交。
- 接口是应用私有的，没有官方授权或公开文档。使用前自行评估它与专注清单服务条款的关系。

## 环境变量

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `FOCUSLIST_WRITE` | `1` 时启动即开启写入 | 只读 |
| `FOCUSLIST_STATE_DIR` | 状态目录，`backups/` 在它的上一级 | 仓库根目录下的 `state/` |
| `FOCUSLIST_BASE_URL` | 接口基址 | `https://www.focustodo.net/` |
| `FOCUSLIST_CACHE_MS` | 读缓存的毫秒数 | `0`，每次读都重新拉取 |

## 已知限制

- **只支持 macOS。** 凭据读取依赖 `security` 命令，其他系统没有。
- **接口未公开。** 依赖应用 7.3 版使用的 `v64/sync`；应用或服务端升级后可能失效，表现为同步返回非 0 状态或字段缺失。
- **没有乐观锁。** 任务记录里没有更新时间字段，写入是"读最新记录 → 改 → 整条推送"。如果应用在同一秒内改了同一条任务，后写的会覆盖先写的。
- **标签删除比应用多做一步。** 应用删除标签时只把标签标记为删除，任务里还留着标签 id；工具默认同时把该标签从所有任务里摘掉，可用 `stripFromTasks=false` 改回应用的行为。
- **重复任务的子任务复制是近似实现。** 下一次重复任务会复制原子任务（未删除的），字段与应用的 `addSubtasksForRepetitionTask` 一致，但应用端未做运行时比对。
- **删除不可在应用里撤销。** 工具按应用的方式把 `state` 设为 `-1`。

## 验证

```bash
node src/selftest.mjs
```

[`src/selftest.mjs`](src/selftest.mjs) 通过 stdio 启动 MCP 服务器，对真实账号跑一遍全部工具：只读拦截、dryRun、创建、改名、查询、完成、取消完成、删除、时间块、标签、清单，最后确认没有残留。它会在账号里创建名为"MCP 自测 …"的任务、标签和清单，跑完后删除。写入前需要已存好凭据。

实际执行结果：33 项检查全部通过。

## 目录结构

```
focuslist-mcp/
├── src/
│   ├── server.mjs     MCP 服务器（stdio），23 个工具的定义
│   ├── store.mjs      读写、写入保护（备份、幂等、回读校验）
│   ├── client.mjs     同步接口客户端（登录、cookie、请求编码）
│   ├── model.mjs      记录模板、字段语义、重复规则、输出格式
│   ├── probe.mjs      只读探针：打印服务端返回的数据形状
│   └── selftest.mjs   端到端自测
├── bin/
│   └── set-credentials.sh   把账号密码写入 Keychain
├── docs/
│   ├── PROTOCOL.md    协议与数据模型，每条结论标了来源
│   └── readme-assets/
│       └── logo.svg   README 首屏标识
├── .gitignore
├── package.json
└── package-lock.json
```

## 改代码

- 有问题或想加功能，开 [issue](https://github.com/WdBlink/focuslist-mcp/issues)。
- 依赖只有 `@modelcontextprotocol/sdk` 和 `zod`。改完跑一次 `node src/selftest.mjs`。
- `node src/probe.mjs` 是只读探针，会把原始响应存到 `state/probe-<时间戳>.json`（不进版本库）。
- 仓库没有针对 README 的测试。
- [docs/PROTOCOL.md](docs/PROTOCOL.md) 的每条结论都带 `[观察]`、`[推断]` 或 `[未知]` 来源标记，改动时保留。
