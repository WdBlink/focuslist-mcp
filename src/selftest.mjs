// End-to-end self test: drives the MCP server over stdio against the live
// account. Creates one clearly named task, exercises every write tool, then
// deletes it. Exits non-zero on any failed expectation.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const child = spawn(process.execPath, ["src/server.mjs"], {
  cwd: root,
  stdio: ["pipe", "pipe", "inherit"],
});

let buffer = "";
const pending = new Map();
let nextId = 1;

child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
  }
});

const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });

const notify = (method, params = {}) =>
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);

const call = async (name, args = {}) => {
  const response = await send("tools/call", { name, arguments: args });
  if (response.error) throw new Error(`${name}: ${response.error.message}`);
  const text = response.result.content?.[0]?.text ?? "{}";
  return { isError: Boolean(response.result.isError), payload: JSON.parse(text) };
};

const results = [];
const check = (label, ok, detail = "") => {
  results.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
};

const init = await send("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "focuslist-selftest", version: "0" },
});
check(
  "initialize",
  init.result?.serverInfo?.name === "focuslist",
  JSON.stringify(init.result?.serverInfo),
);
notify("notifications/initialized");

const tools = await send("tools/list");
const names = (tools.result?.tools ?? []).map((tool) => tool.name).sort();
check("tools/list 23 个工具", names.length === 23, names.join(", "));

const status = await call("status");
check("status 只读启动", status.payload.writeEnabled === false, JSON.stringify(status.payload.counts));

const projects = await call("list_projects");
const project = projects.payload?.[0];
check("list_projects", Array.isArray(projects.payload) && projects.payload.length > 0, `${projects.payload?.length} 个清单`);

const blocked = await call("create_task", { name: "不应被创建" });
check("只读模式拦截写入", blocked.isError === true, blocked.payload.error);

await call("set_write_mode", { enabled: true });
const name = `MCP 自测 ${new Date().toISOString().slice(0, 19)}Z`;

const dry = await call("create_task", { name, projectId: project.id, dryRun: true });
check("create_task dryRun 不写入", dry.payload.dryRun === true && !dry.payload.records);

const created = await call("create_task", {
  name,
  projectId: project.id,
  remark: "自测备注",
  priority: "high",
  deadline: "2026-12-31",
});
const taskId = created.payload.records?.[0]?.id;
check("create_task", created.payload.verified === true && Boolean(taskId), `id=${taskId}`);

const fetched = await call("get_task", { taskId });
check(
  "get_task 字段一致",
  fetched.payload.name === name &&
    fetched.payload.remark === "自测备注" &&
    fetched.payload.priority === 3,
  `priority=${fetched.payload.priority} deadline=${fetched.payload.deadline}`,
);

const subtask = await call("create_subtask", { taskId, name: "自测子任务" });
const subtaskId = subtask.payload.records?.[0]?.id;
check("create_subtask", subtask.payload.verified === true && Boolean(subtaskId));

const renamed = await call("update_task", { taskId, name: `${name}（改名）`, priority: 1 });
check(
  "update_task",
  renamed.payload.verified === true && renamed.payload.records[0].priority === 1,
  `name=${renamed.payload.records?.[0]?.name}`,
);

const found = await call("list_tasks", { query: "自测", status: "all" });
check(
  "list_tasks 查询命中",
  found.payload.tasks?.some((task) => task.id === taskId),
  `total=${found.payload.total}`,
);

const subDone = await call("update_subtask", { subtaskId, finished: true });
check("update_subtask", subDone.payload.verified === true && subDone.payload.records[0].finished === true);

const completed = await call("complete_task", { taskId });
check("complete_task", completed.payload.verified === true && completed.payload.records[0].finished === true);

const reopened = await call("uncomplete_task", { taskId });
check("uncomplete_task", reopened.payload.verified === true && reopened.payload.records[0].finished === false);

const deletedSub = await call("delete_subtask", { subtaskId });
check("delete_subtask", deletedSub.payload.verified === true);

const blockStart = new Date();
blockStart.setHours(blockStart.getHours() + 1, 0, 0, 0);
const blockEnd = new Date(blockStart.getTime() + 30 * 60000);
const block = await call("create_schedule", {
  taskId,
  start: blockStart.toISOString(),
  end: blockEnd.toISOString(),
});
const scheduleId = block.payload.records?.[0]?.id;
check(
  "create_schedule",
  block.payload.verified === true && block.payload.records?.[0]?.minutes === 30,
  `id=${scheduleId}`,
);
const blocks = await call("list_schedules", {
  from: blockStart.toISOString(),
  to: blockEnd.toISOString(),
});
check(
  "list_schedules 命中",
  blocks.payload.some((entry) => entry.id === scheduleId),
  `${blocks.payload.length} 个时间块`,
);
const blockDeleted = await call("delete_schedule", { scheduleId });
check("delete_schedule", blockDeleted.payload.verified === true);

const deleted = await call("delete_task", { taskId });
check("delete_task", deleted.payload.verified === true && deleted.payload.records[0].deleted === true);

const after = await call("list_tasks", { query: "自测", status: "active" });
check("删除后活动列表无残留", after.payload.total === 0, `total=${after.payload.total}`);

const inTasks = await call("create_task", {
  name: `${name} 内置任务列表`,
  projectId: "id-task-tasks",
});
const inTasksId = inTasks.payload.records?.[0]?.id;
check(
  "create_task 写入内置任务列表",
  inTasks.payload.verified === true && inTasks.payload.records?.[0]?.projectId === "id-task-tasks",
  `id=${inTasksId}`,
);
const inTasksDeleted = await call("delete_task", { taskId: inTasksId });
check("删除内置任务列表里的测试任务", inTasksDeleted.payload.verified === true);

const tag = await call("create_tag", { name: `${name} 标签` });
const tagId = tag.payload.records?.[0]?.id;
const tagName = tag.payload.records?.[0]?.name;
check("create_tag", tag.payload.verified === true && Boolean(tagId), `id=${tagId}`);

const tagged = await call("create_task", {
  name: `${name} 带标签`,
  projectId: "id-task-tasks",
  tags: [tagName],
});
const taggedId = tagged.payload.records?.[0]?.id;
check(
  "create_task 按名称引用标签",
  tagged.payload.verified === true && tagged.payload.records?.[0]?.tagNames?.includes(tagName),
  `tagNames=${JSON.stringify(tagged.payload.records?.[0]?.tagNames)}`,
);

const tagList = await call("list_tags", {});
check("list_tags 包含新标签", tagList.payload.some((entry) => entry.id === tagId));

const tagDeleted = await call("delete_tag", { tagId });
check("delete_tag", tagDeleted.payload.verified === true);
const stripped = await call("get_task", { taskId: taggedId });
check("删除标签后任务不再引用它", stripped.payload.tags.length === 0);

const newProject = await call("create_project", { name: `${name} 清单` });
const newProjectId = newProject.payload.records?.[0]?.id;
check("create_project", newProject.payload.verified === true && Boolean(newProjectId));

const renamedProject = await call("update_project", {
  projectId: newProjectId,
  name: `${name} 清单（改名）`,
});
check(
  "update_project",
  renamedProject.payload.verified === true &&
    renamedProject.payload.records[0].name === `${name} 清单（改名）`,
);

const inProject = await call("create_task", {
  name: `${name} 清单内任务`,
  projectId: newProjectId,
});
const inProjectId = inProject.payload.records?.[0]?.id;
check(
  "create_task 指定清单",
  inProject.payload.verified === true &&
    inProject.payload.records[0].projectName === `${name} 清单（改名）`,
);

const projectDeleted = await call("delete_project", { projectId: newProjectId });
check("delete_project", projectDeleted.payload.verified === true);
const hidden = await call("get_task", { taskId: inProjectId });
check("清单删除后其任务被隐藏", hidden.payload.deleted === true);

await call("delete_task", { taskId: taggedId });

await call("set_write_mode", { enabled: false });
const endStatus = await call("status");
check("恢复只读", endStatus.payload.writeEnabled === false);

const failed = results.filter((result) => !result.ok);
console.log(`\n结果：${results.length - failed.length}/${results.length} 通过`);
child.stdin.end();
process.exit(failed.length === 0 ? 0 : 1);
