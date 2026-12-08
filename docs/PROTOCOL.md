# 专注清单（Focus To-Do）同步协议与数据模型

结论都标了来源：`[观察]` 是从应用包或服务端响应里直接读到的，`[推断]` 是据此推出的，`[未知]` 是没有验证的。

## 目标

- 应用：`/Applications/WebPomodoro.app`，`CFBundleShortVersionString 7.3`，`CFBundleVersion 45`，bundle id `com.macpomodoro`，中文显示名「专注清单」`[观察]`
- 形态：Swift 原生壳 + WKWebView 内嵌前端（`Contents/Resources/WebContent`），链接 CoreData、AFNetworking、CryptoSwift `[观察]`
- 沙盒开启，entitlement 只有 `network.client` 和 `files.user-selected.read-only`；没有 URL scheme、AppleScript 字典、Shortcuts intents、App Group `[观察]`
- 本地存储是 WKWebView 里的 IndexedDB `PomodoroDB6` 和 localStorage `[观察]`；本机容器 `~/Library/Containers/com.macpomodoro/Data` 受 TCC 保护，未读取

## 服务端接口

基址 `https://www.focustodo.net/`（备用 `https://app.hk1.focustodo.net/`）`[观察]`。请求是 `application/x-www-form-urlencoded`，带 cookie。

### 登录

`POST v63/user/login`，表单 `account`、`password`、`client=osx` `[观察]`

响应：`{status, acct, pid, uid, name, jsessionId, portrait, avatarTimestamp, expiredDate}` `[观察]`

应用把这五个值写成 cookie `ACCT / PID / UID / NAME / JSESSIONID`，有效期 10000 天 `[观察]`。`name` 是用户名的 base64 `[观察]`。

### 同步

`POST v64/sync`，表单字段 `[观察]`：

| 字段 | 含义 |
| --- | --- |
| `timestamp` | 客户端已知的服务端时间戳；`0` 表示全量拉取 |
| `clientId` | `osx-<uuid>` |
| `client` | `osx` |
| `projects` `tasks` `subtasks` `pomodoros` `schedules` | 五个集合，**每个都是 JSON 字符串** |
| `acct` `name` `pid` `uid` | 与 cookie 相同的值 |

响应：`{status, timestamp, projects[], tasks[], subtasks[], pomodoros[], schedules[], jsessionId}` `[观察]`

已验证的行为：

- 五个集合缺任何一个，服务端返回 `{"status":-9}` `[观察]`
- 集合以 jQuery 的 `tasks[0][id]=…` 形式编码也返回 `-9`；必须是 JSON 字符串 `[观察]`
- 记录必须完整：只推 `{id, name}` 返回 `-9`；推服务端返回的完整记录返回 `status:0` `[观察]`
- `timestamp=0` 且五个集合都是 `[]` 时返回全量数据 `[观察]`
- `status` 为 `-1` 或 `-2` 表示会话失效，应用会登出 `[观察]`；`v60/sync` 用同样的参数返回 `status:1` 和数据 `[观察]`

### 其他端点

| 端点 | 用途 | 状态 |
| --- | --- | --- |
| `GET v64/user/config` | 头像、每日目标、`tasksTimestamp`、`configTimestamp`、`expiredDate` | `[观察]` |
| `GET v60/property?client=osx` | `version`、`minVersion`、`lastVersion`、`servers`、`priceInfo`、`publicKey` | `[观察]` |
| `GET v65/access` | 服务可达性探测，返回 `{"status":0}` | `[观察]` |
| `v63/user`、`v61/group/*`、`v62/user/point` 等 | 用户与小组功能 | `[观察]`，未使用 |

应用还订阅 `wss://mq.focustodo.net:61615` 的 `/topic/Pomodoro`，收到 `SYNC` 消息就触发同步 `[观察]`。本工具不使用推送通道。

## 数据模型

### 集合与主键

`Project`、`Task`、`Subtask`、`Pomodoro`、`Schedule` 主键都是 `id`（大写 UUID）；另有 `Group`、`GroupUser`、`Message` `[观察]`。

### Task

服务端返回的字段 `[观察]`：

```
id, name, projectId, state, isDeleted, isFinished, finishedDate,
creationDate, deadline, reminderDate, order, priority,
estimatePomoNum, actualPomoNum, pomodoroInterval,
rCycle, rUnit, rValue, rFirstDeadline, rId, remark, tags, hasSubtask
```

| 字段 | 语义 | 来源 |
| --- | --- | --- |
| `state` | `0` 正常，`1` 软删除，`-1` 彻底删除 | `[观察]` 分布 + 应用代码 |
| `isDeleted` | 服务端按 `state` 派生 | `[推断]` |
| `priority` | `0` 无，`1` 低，`2` 中，`3` 高 | `[观察]` `priorityOfType` |
| `deadline` `reminderDate` `finishedDate` `creationDate` | 毫秒时间戳，`0` 表示没有 | `[观察]` |
| `pomodoroInterval` | 每个番茄的秒数，常见 1500/1800/2700/3600 | `[观察]` |
| `estimatePomoNum` `actualPomoNum` | 计划/实际番茄数 | `[观察]` |
| `rCycle` `rUnit` `rValue` `rFirstDeadline` `rId` | 重复规则与系列 id | `[观察]` |
| `tags` | 标签 id 的逗号分隔串 | `[观察]` `tags.split(",")` |
| `order` | 清单内位置，越小越靠上；应用新建时取最小值减 10000 | `[观察]` |
| `hasSubtask` | 是否有子任务 | `[观察]` |

应用本地记录还带 `objType`、`sync`、`rStartDate`、`rEndDate`、`reminders`、`isExpanded`，服务端响应里没有这些字段 `[观察]`。

### Subtask

`id, taskId, name, state, isDeleted, isFinished, finishedDate, creationDate, order, estimatedPomoNum` `[观察]`

### Project

`id, name, type, state, isDeleted, isDefault, order, color, parentId, creationDate` `[观察]`

| `type` | 含义 |
| --- | --- |
| 1000 | 普通清单（`project`） |
| 2000 | 文件夹（`folder`） |
| 3000 | 标签（`tag`） |
| 4000–4007 | 今天、明天、即将到期、某天、未来 7 天、逾期、本周 |
| 5000–5003 | 无、低、中、高优先级 |
| 7000–7005 | 全部、日程、搜索、历史、任务 |

`[观察]` 数值来自应用里的类型枚举（`l.project=1e3, l.folder=2e3, l.tag=3e3 …`）。

### 内置"任务"列表

应用有一个内置容器 `id-task-tasks`（类型 7005，中文名"任务"），侧栏排第一项 `[观察]`。任务可以放在里面，但服务端的 `projects` 集合里没有它的记录 `[观察]`；应用里不属于任何清单的任务都落在这个容器里 `[观察]`。工具把它建模成一个合成清单，并在未指定清单时作为兜底目标。

### 清单、文件夹、标签

三者同在 `projects` 集合里，用 `type` 区分 `[观察]`。新建记录的模板来自应用的 `projectManager.newProject` `[观察]`：

```
{id, objType:"PROJECT", creationDate, state:0, name:"", order:0, color,
 isDefault:false, parentId:"", orderingRule, type, imageName:"", expanded:true, sync:0}
```

- `orderingRule` 是数字：`project=0, deadline=1, priority=2, customized=3` `[观察]`；新建清单用 `3`，新建标签用 `0`
- 新建清单和标签的 `order` 取同类记录里最大的 `order` 加 10000，排在最后 `[推断]`
- 删除清单：清单 `state:-1`，其任务和子任务设为 `state:1`（隐藏）`[观察]`
- 删除文件夹：子项的 `parentId` 清空，文件夹 `state:-1` `[观察]`
- 删除标签：应用只把标签设为 `state:-1`，任务里的标签 id 保留 `[观察]`；工具默认会把该 id 从任务里摘掉

任务的 `tags` 字段是标签 id 的逗号分隔串 `[观察]`。

### Schedule / Pomodoro

- `Schedule`：`id, taskId, subtaskId, creationDate, endDate, interval, state` `[观察]`
- `Pomodoro`：`id, taskId, subtaskId, creationDate, endDate, interval, pomodoroInterval, isManual, state` `[观察]`

`Schedule` 是应用日历里的时间块 `[观察]`：

- `endDate` 是块的**结束**时刻，`interval` 是时长，**单位秒**（小于 100000 时按秒处理）
- 起点 = `endDate − 时长`；时长为 0 时退回任务的 `pomodoroInterval`，再退回设置里的工作时长
- 日历只显示"结束晚于当天开始、且起点早于当天结束"的块
- 应用本地记录还带 `objType:"SCHEDULE"`、`isAllDay`、`sync`，服务端响应里没有这些字段

## 应用里的写入语义

来自应用代码 `[观察]`：

- 新任务模板：`{id, objType:"TASK", creationDate, name:"", state:0, estimatePomoNum:0, actualPomoNum:0, pomodoroInterval:<设置里的工作时长>, projectId:"", deadline:0, isFinished:false, finishedDate:0, reminderDate:0, rCycle:0, rFirstDeadline:0, rUnit:"", rValue:"", rId:"", rStartDate:0, rEndDate:0, reminders:"", remark:"", order:0, hasSubtask:false, isExpanded:false, priority:0, tags:"", sync:0}`
- 完成：`isFinished:true, finishedDate:now, rCycle:0, rUnit:"", rValue:"", rFirstDeadline:0`，同时生成下一次重复任务
- 取消完成：`isFinished:false, finishedDate:0`
- 删除：`state:-1`，并把子任务和番茄记录也设为 `-1`

### 重复规则

`getNextRepetitionDate(task, from)`，`from` 是当前截止时间 `[观察]`：

- `days`：`from` 当天结束 + `rCycle` 天
- `weeks`：`rValue` 是星期数字（逗号分隔，`0` 视为 `7`）；取第一个大于当前星期的值，加相应天数；末尾补 `rValue[0] + 7 * rCycle` 保证有解
- `months`：按 `rFirstDeadline` 在月内的偏移，加 `rCycle` 月，超出月末则取月末
- 其他（`years`）：加 `rCycle` 年

下一次任务的截止时间从这个日期反复推进，直到不早于今天 `[观察]`。提醒时间按截止日结束时刻的差值平移 `[观察]`。

## 证据位置

- 前端与业务逻辑：`/Applications/WebPomodoro.app/Contents/Resources/WebContent/js/main.js`
- 应用信息与权限：`Contents/Info.plist`、`codesign -d --entitlements -`
- 服务端响应样例：运行 `node src/probe.mjs` 会做一次全量拉取，把原始响应存到 `state/probe-<时间戳>.json`。`state/` 含账号数据，不进版本库。
