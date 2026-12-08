#!/usr/bin/env node
// MCP server for 专注清单 (Focus To-Do).
// stdio transport; works in Claude Code and Codex.
//
// Starts read-only. Writes need set_write_mode(enabled=true) or the
// environment variable FOCUSLIST_WRITE=1.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { FocusListStore } from "./store.mjs";

const store = new FocusListStore({
  writeEnabled: process.env.FOCUSLIST_WRITE === "1",
  cacheTtlMs: Number(process.env.FOCUSLIST_CACHE_MS ?? 0),
});
await store.init();

const server = new McpServer(
  { name: "focuslist", version: "0.1.0" },
  {
    capabilities: { tools: {} },
    instructions:
      "Read and write tasks in the user's 专注清单 (Focus To-Do) account. " +
      "Reads always reflect the server's current state. Writes are disabled until " +
      "set_write_mode(enabled=true) is called; every write tool accepts dryRun. " +
      "Times accept epoch milliseconds, an ISO 8601 datetime, or YYYY-MM-DD (end of that day, local time). " +
      "Priority is 0-3 (none, low, medium, high) or one of those names. " +
      "Field conventions the user asked for: remark holds a short description of the task's background and current progress; " +
      "estimatePomoNum x pomodoroInterval is the expected time; tags are kept for later analysis, so prefer existing tags and create a new one only when nothing fits; " +
      "tasks belong to a project, or to the built-in 任务 list when they are not part of one.",
  },
);

const dateValue = z
  .union([z.string(), z.number()])
  .describe("epoch ms, ISO 8601 datetime, or YYYY-MM-DD (end of day, local time); 0 or empty clears it");
const priorityValue = z
  .union([z.number().int().min(0).max(3), z.enum(["none", "low", "medium", "high"])])
  .describe("0 none, 1 low, 2 medium, 3 high");
const dryRun = z
  .boolean()
  .optional()
  .describe("true: compute and return what would be pushed, without writing");
const idempotencyKey = z
  .string()
  .optional()
  .describe("repeat the same key to get the first created record instead of a duplicate");

const run = async (action) => {
  try {
    const payload = await action();
    return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
  } catch (error) {
    const payload = {
      ok: false,
      error: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
    process.stderr.write(`[focuslist] ${error.message}\n`);
    return { isError: true, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
  }
};

server.registerTool(
  "status",
  {
    title: "Account and mode status",
    description:
      "Account, write mode, and counts of projects, active/finished/deleted tasks, subtasks and pomodoro records.",
    inputSchema: {},
  },
  () => run(() => store.status()),
);

server.registerTool(
  "list_projects",
  {
    title: "List projects",
    description:
      "Lists the account's projects (清单) with active and finished task counts, starting with the built-in 任务 list (id-task-tasks), which holds tasks that are not in any project. Folders, tags and built-in smart lists are hidden unless includeSystem is true.",
    inputSchema: {
      includeDeleted: z.boolean().optional().describe("also list deleted projects"),
      includeSystem: z
        .boolean()
        .optional()
        .describe("also list folders, tags and built-in smart lists"),
    },
  },
  (args) => run(() => store.listProjects(args)),
);

server.registerTool(
  "list_tasks",
  {
    title: "List and search tasks",
    description:
      "Lists tasks, newest project order first by default. `query` matches task name and remark (substring, case-insensitive). Use status=all to include deleted tasks.",
    inputSchema: {
      projectId: z.string().optional(),
      projectName: z.string().optional().describe("exact project name; use projectId when names repeat"),
      status: z.enum(["active", "finished", "all"]).optional().describe("default active (unfinished, not deleted)"),
      query: z.string().optional(),
      priority: priorityValue.optional(),
      dueBefore: dateValue.optional(),
      dueAfter: dateValue.optional(),
      hasDeadline: z.boolean().optional(),
      limit: z.number().int().min(1).max(500).optional().describe("default 50"),
      offset: z.number().int().min(0).optional(),
      sort: z.enum(["order", "deadline", "createdAt", "name"]).optional(),
    },
  },
  (args) => run(() => store.listTasks(args)),
);

server.registerTool(
  "get_task",
  {
    title: "Get one task",
    description: "One task with its subtasks and pomodoro totals.",
    inputSchema: { taskId: z.string() },
  },
  (args) => run(() => store.getTask(args.taskId)),
);

server.registerTool(
  "create_task",
  {
    title: "Create a task",
    description:
      "Creates a task. Without projectId/projectName the account's default project is used, " +
      "or the built-in 任务 list (projectId id-task-tasks) when there is none. " +
      "Returns the stored record after a read-back check.",
    inputSchema: {
      name: z.string(),
      projectId: z.string().optional(),
      projectName: z.string().optional(),
      deadline: dateValue.optional(),
      reminderAt: dateValue.optional(),
      remark: z.string().optional(),
      priority: priorityValue.optional(),
      estimatePomoNum: z.number().int().min(0).optional().describe("planned pomodoro count"),
      pomodoroInterval: z.number().int().min(0).optional().describe("seconds per pomodoro, default 1800"),
      tags: z.array(z.string()).optional().describe("tag names or ids"),
      createMissingTags: z
        .boolean()
        .optional()
        .describe("create tags that do not exist yet instead of failing"),
      dryRun,
      idempotencyKey,
    },
  },
  (args) => run(() => store.createTask(args)),
);

server.registerTool(
  "update_task",
  {
    title: "Update task fields",
    description:
      "Patches the named fields of a task and leaves the rest as the server has them. Send only the fields to change.",
    inputSchema: {
      taskId: z.string(),
      name: z.string().optional(),
      projectId: z.string().optional(),
      projectName: z.string().optional(),
      deadline: dateValue.optional(),
      reminderAt: dateValue.optional(),
      remark: z.string().optional(),
      priority: priorityValue.optional(),
      estimatePomoNum: z.number().int().min(0).optional(),
      pomodoroInterval: z.number().int().min(0).optional(),
      tags: z.array(z.string()).optional().describe("tag names or ids; replaces the task's current tags"),
      createMissingTags: z
        .boolean()
        .optional()
        .describe("create tags that do not exist yet instead of failing"),
      order: z.number().optional().describe("position inside the project; smaller is higher"),
      dryRun,
    },
  },
  (args) => run(() => store.updateTask(args.taskId, args)),
);

server.registerTool(
  "complete_task",
  {
    title: "Complete a task",
    description:
      "Marks a task finished. A repeating task also gets its next occurrence created, unless skipRepeat is true.",
    inputSchema: {
      taskId: z.string(),
      skipRepeat: z.boolean().optional(),
      dryRun,
    },
  },
  (args) => run(() => store.completeTask(args.taskId, args)),
);

server.registerTool(
  "uncomplete_task",
  {
    title: "Reopen a task",
    description: "Clears the finished flag of a task.",
    inputSchema: { taskId: z.string(), dryRun },
  },
  (args) => run(() => store.uncompleteTask(args.taskId, args)),
);

server.registerTool(
  "delete_task",
  {
    title: "Delete a task",
    description:
      "Deletes a task together with its subtasks and pomodoro records, the way the app does. This cannot be undone from the app's UI.",
    inputSchema: { taskId: z.string(), dryRun },
  },
  (args) => run(() => store.deleteTask(args.taskId, args)),
);

server.registerTool(
  "create_subtask",
  {
    title: "Create a subtask",
    description: "Adds a subtask to a task.",
    inputSchema: {
      taskId: z.string(),
      name: z.string(),
      estimatedPomoNum: z.number().int().min(0).optional(),
      dryRun,
      idempotencyKey,
    },
  },
  (args) => run(() => store.createSubtask(args.taskId, args)),
);

server.registerTool(
  "update_subtask",
  {
    title: "Update a subtask",
    description: "Renames a subtask, sets its finished flag, or changes its order.",
    inputSchema: {
      subtaskId: z.string(),
      name: z.string().optional(),
      finished: z.boolean().optional(),
      order: z.number().optional(),
      estimatedPomoNum: z.number().int().min(0).optional(),
      dryRun,
    },
  },
  (args) => run(() => store.updateSubtask(args.subtaskId, args)),
);

server.registerTool(
  "delete_subtask",
  {
    title: "Delete a subtask",
    description: "Deletes a subtask.",
    inputSchema: { subtaskId: z.string(), dryRun },
  },
  (args) => run(() => store.deleteSubtask(args.subtaskId, args)),
);

server.registerTool(
  "list_schedules",
  {
    title: "List time blocks",
    description:
      "Lists the app's calendar time blocks (日程) overlapping a window, today by default. Every block belongs to a task.",
    inputSchema: {
      from: dateValue.optional(),
      to: dateValue.optional(),
    },
  },
  (args) => run(() => store.listSchedules(args)),
);

server.registerTool(
  "create_schedule",
  {
    title: "Create a time block",
    description:
      "Blocks calendar time for a task, the way the app's 日程 view does. start and end must be datetimes (ISO 8601 or epoch ms); a plain date is not enough.",
    inputSchema: {
      taskId: z.string(),
      subtaskId: z.string().optional(),
      start: dateValue,
      end: dateValue,
      dryRun,
    },
  },
  (args) => run(() => store.createSchedule(args)),
);

server.registerTool(
  "delete_schedule",
  {
    title: "Delete a time block",
    description: "Removes a calendar time block. The task itself is not touched.",
    inputSchema: { scheduleId: z.string(), dryRun },
  },
  (args) => run(() => store.deleteSchedule(args.scheduleId, args)),
);

server.registerTool(
  "list_tags",
  {
    title: "List tags",
    description:
      "Lists tags with how many active and finished tasks reference them. Tasks reference tags by id; pass tag names to create_task/update_task and they are resolved for you.",
    inputSchema: {
      includeDeleted: z.boolean().optional(),
    },
  },
  (args) => run(() => store.listTags(args)),
);

server.registerTool(
  "create_tag",
  {
    title: "Create a tag",
    description: "Creates a tag. Names must be unique among active tags.",
    inputSchema: {
      name: z.string(),
      color: z.string().optional().describe("six hex digits without #, e.g. FF7F55"),
      dryRun,
    },
  },
  (args) => run(() => store.createTag(args)),
);

server.registerTool(
  "update_tag",
  {
    title: "Update a tag",
    description: "Renames a tag or changes its color or order.",
    inputSchema: {
      tagId: z.string(),
      name: z.string().optional(),
      color: z.string().optional(),
      order: z.number().optional(),
      dryRun,
    },
  },
  (args) => run(() => store.updateTag(args)),
);

server.registerTool(
  "delete_tag",
  {
    title: "Delete a tag",
    description:
      "Deletes a tag. By default the tag is also removed from every task that references it; pass stripFromTasks=false to leave the references in place, as the app does.",
    inputSchema: {
      tagId: z.string(),
      stripFromTasks: z.boolean().optional(),
      dryRun,
    },
  },
  (args) => run(() => store.deleteTag(args)),
);

server.registerTool(
  "create_project",
  {
    title: "Create a project",
    description:
      "Creates a project (清单). Optionally places it inside a folder (type 2000) with parentId. New projects are appended below the existing ones.",
    inputSchema: {
      name: z.string(),
      color: z.string().optional().describe("six hex digits without #, e.g. FF7F55"),
      parentId: z.string().optional().describe("folder id; omit for a top-level project"),
      dryRun,
    },
  },
  (args) => run(() => store.createProject(args)),
);

server.registerTool(
  "update_project",
  {
    title: "Update a project",
    description: "Renames a project, or changes its color, folder, or order.",
    inputSchema: {
      projectId: z.string(),
      name: z.string().optional(),
      color: z.string().optional(),
      parentId: z.string().optional().describe("folder id, or empty string to move it to the top level"),
      order: z.number().optional(),
      dryRun,
    },
  },
  (args) => run(() => store.updateProject(args)),
);

server.registerTool(
  "delete_project",
  {
    title: "Delete a project",
    description:
      "Deletes a project. With deleteTasks=true (the default, and what the app does) its tasks and their subtasks are hidden as well; with false the tasks stay and point at a project that no longer exists.",
    inputSchema: {
      projectId: z.string(),
      deleteTasks: z.boolean().optional(),
      dryRun,
    },
  },
  (args) => run(() => store.deleteProject(args)),
);

server.registerTool(
  "set_write_mode",
  {
    title: "Enable or disable writes",
    description:
      "Turns write access on or off for this session. The server starts read-only; set enabled=true before create/update/complete/delete.",
    inputSchema: { enabled: z.boolean() },
  },
  (args) =>
    run(async () => ({
      ok: true,
      writeEnabled: store.setWriteMode(args.enabled),
      note: args.enabled
        ? "写入已开启：create/update/complete/delete 现在会修改账号数据。"
        : "写入已关闭：只读。",
    })),
);

await server.connect(new StdioServerTransport());
process.stderr.write("[focuslist] ready\n");
