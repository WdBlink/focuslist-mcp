// Data access and write operations for 专注清单 (Focus To-Do).
//
// Reads always pull the full dataset from the account's sync endpoint, so a
// read reflects whatever the app and other devices have synced so far.
//
// Writes follow one path: pull fresh -> patch the server's own record ->
// back up -> push -> pull again -> compare the stored record with what was
// sent. A write is only reported as verified when the read-back matches.

import { mkdir, readFile, writeFile, chmod, readdir, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { FocusListClient, defaultStateDir } from "./client.mjs";
import {
  COLLECTIONS,
  ORDERING_RULE,
  PRIORITY,
  TASKS_PROJECT,
  TASKS_PROJECT_ID,
  appendOrder,
  buildNextRepetition,
  builtinProjectName,
  endOfDay,
  isActive,
  isDeleted,
  newProjectRecord,
  newScheduleRecord,
  newSubtaskRecord,
  newTaskRecord,
  nextOrder,
  presentProject,
  presentSchedule,
  presentSubtask,
  presentTag,
  presentTask,
  scheduleDurationMs,
  startOfDay,
  tagIdsOf,
  toEpochMs,
} from "./model.mjs";

const BACKUP_KEEP = 20;
const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export class FocusListError extends Error {
  constructor(message, details) {
    super(message);
    this.name = "FocusListError";
    this.details = details;
  }
}

const requireText = (value, field) => {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new FocusListError(`${field} 不能为空`);
  return text;
};

const requirePriority = (value) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && value in PRIORITY) return PRIORITY[value];
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 3) {
    throw new FocusListError(`priority 只能是 0-3 或 none/low/medium/high，收到 ${value}`);
  }
  return number;
};

const requireCount = (value, field) => {
  if (value === undefined || value === null) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) {
    throw new FocusListError(`${field} 必须是非负整数，收到 ${value}`);
  }
  return number;
};

export class FocusListStore {
  constructor({
    stateDir = defaultStateDir(),
    backupDir = path.join(stateDir, "..", "backups"),
    client,
    cacheTtlMs = 0,
    writeEnabled = false,
  } = {}) {
    this.stateDir = stateDir;
    this.backupDir = backupDir;
    this.client = client ?? new FocusListClient({ stateDir });
    this.cacheTtlMs = cacheTtlMs;
    this.writeEnabled = writeEnabled;
    this.cache = null;
    this.cacheAt = 0;
  }

  async init() {
    await this.client.init();
    await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    return this;
  }

  setWriteMode(enabled) {
    this.writeEnabled = Boolean(enabled);
    return this.writeEnabled;
  }

  idempotencyPath() {
    return path.join(this.stateDir, "idempotency.json");
  }

  async data({ force = false } = {}) {
    const now = Date.now();
    if (!force && this.cache && now - this.cacheAt < this.cacheTtlMs) return this.cache;
    const result = await this.client.sync({ timestamp: 0 });
    const data = {
      timestamp: result.timestamp,
      fetchedAt: new Date().toISOString(),
    };
    for (const key of COLLECTIONS) data[key] = result[key] ?? [];
    this.cache = data;
    this.cacheAt = now;
    return data;
  }

  // ---------- reads ----------

  async status() {
    const data = await this.data();
    const activeTasks = data.tasks.filter((task) => isActive(task));
    return {
      account: this.client.session?.name ?? null,
      uid: this.client.session?.uid ?? null,
      clientId: this.client.clientId,
      baseUrl: this.client.baseUrl,
      writeEnabled: this.writeEnabled,
      fetchedAt: data.fetchedAt,
      serverTimestamp: data.timestamp,
      counts: {
        projects: data.projects.filter((project) => project.type === 1000 && isActive(project)).length,
        activeTasks: activeTasks.filter((task) => !task.isFinished).length,
        finishedTasks: activeTasks.filter((task) => task.isFinished).length,
        deletedTasks: data.tasks.length - activeTasks.length,
        subtasks: data.subtasks.filter(isActive).length,
        pomodoros: data.pomodoros.filter(isActive).length,
        schedules: data.schedules.filter(isActive).length,
      },
    };
  }

  async listProjects({ includeDeleted = false, includeSystem = false } = {}) {
    const data = await this.data();
    const projects = data.projects.filter((project) => {
      if (!includeDeleted && isDeleted(project)) return false;
      if (!includeSystem && project.type !== 1000) return false;
      return true;
    });
    const counts = new Map();
    for (const task of data.tasks) {
      if (!isActive(task)) continue;
      const entry = counts.get(task.projectId) ?? { activeTasks: 0, finishedTasks: 0 };
      if (task.isFinished) entry.finishedTasks += 1;
      else entry.activeTasks += 1;
      counts.set(task.projectId, entry);
    }
    const builtin = presentProject(TASKS_PROJECT, counts.get(TASKS_PROJECT_ID) ?? {});
    builtin.builtin = true;
    return [
      builtin,
      ...projects
        .sort((a, b) => a.order - b.order)
        .map((project) => presentProject(project, counts.get(project.id) ?? {})),
    ];
  }

  async listTasks({
    projectId,
    projectName,
    status = "active",
    query,
    priority,
    dueBefore,
    dueAfter,
    hasDeadline,
    limit = 50,
    offset = 0,
    sort = "order",
  } = {}) {
    const data = await this.data();
    let projectFilter = null;
    if (projectId || projectName) {
      const project = this.#resolveProject(data, { projectId, projectName });
      projectFilter = project.id;
    }
    const priorityValue = requirePriority(priority);
    const before = dueBefore ? toEpochMs(dueBefore, { field: "dueBefore" }) : null;
    const after = dueAfter ? toEpochMs(dueAfter, { field: "dueAfter" }) : null;
    const needle = query ? String(query).toLowerCase() : null;

    let tasks = data.tasks.filter((task) => {
      if (status !== "all" && !isActive(task)) return false;
      if (status === "active" && task.isFinished) return false;
      if (status === "finished" && !task.isFinished) return false;
      if (projectFilter && task.projectId !== projectFilter) return false;
      if (priorityValue !== undefined && task.priority !== priorityValue) return false;
      if (before !== null && (!task.deadline || task.deadline > before)) return false;
      if (after !== null && (!task.deadline || task.deadline < after)) return false;
      if (hasDeadline === true && !task.deadline) return false;
      if (hasDeadline === false && task.deadline) return false;
      if (needle) {
        const haystack = `${task.name}\n${task.remark}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });

    const sorters = {
      order: (a, b) => a.order - b.order,
      deadline: (a, b) => (a.deadline || Number.MAX_SAFE_INTEGER) - (b.deadline || Number.MAX_SAFE_INTEGER),
      createdAt: (a, b) => b.creationDate - a.creationDate,
      name: (a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"),
    };
    tasks = tasks.sort(sorters[sort] ?? sorters.order);

    const total = tasks.length;
    const page = tasks.slice(offset, offset + limit);
    const projectNames = new Map(data.projects.map((project) => [project.id, project.name]));
    projectNames.set(TASKS_PROJECT_ID, TASKS_PROJECT.name);
    const tagNames = this.#tagNames(data);
    const subtasksByTask = new Map();
    for (const subtask of data.subtasks) {
      if (!isActive(subtask)) continue;
      const list = subtasksByTask.get(subtask.taskId) ?? [];
      list.push(subtask);
      subtasksByTask.set(subtask.taskId, list);
    }
    return {
      total,
      offset,
      limit,
      tasks: page.map((task) =>
        presentTask(task, {
          projectName: projectNames.get(task.projectId) ?? null,
          tagNames,
          subtasks: (subtasksByTask.get(task.id) ?? []).sort((a, b) => a.order - b.order),
        }),
      ),
    };
  }

  async getTask(taskId) {
    const data = await this.data();
    const task = data.tasks.find((candidate) => candidate.id === taskId);
    if (!task) throw new FocusListError(`任务不存在：${taskId}`);
    const project = data.projects.find((candidate) => candidate.id === task.projectId);
    const subtasks = data.subtasks
      .filter((subtask) => subtask.taskId === task.id && isActive(subtask))
      .sort((a, b) => a.order - b.order);
    const pomodoros = data.pomodoros.filter(
      (pomodoro) => pomodoro.taskId === task.id && isActive(pomodoro),
    );
    return {
      ...presentTask(task, {
        projectName: project?.name ?? builtinProjectName(task.projectId),
        tagNames: this.#tagNames(data),
        subtasks,
      }),
      pomodoroSessions: pomodoros.length,
      focusedSeconds: pomodoros.reduce((sum, pomodoro) => sum + (pomodoro.interval || 0), 0),
    };
  }

  // ---------- writes ----------

  async createTask(input = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const replay = await this.#replay("task", input.idempotencyKey, data);
    if (replay) return replay;

    const name = requireText(input.name, "name");
    const project = this.#resolveProject(data, input);
    const projectTasks = data.tasks.filter((task) => task.projectId === project.id);
    const { ids: tagIds, records: newTags } = this.#resolveTags(data, input.tags, {
      createMissing: input.createMissingTags,
    });
    const record = newTaskRecord({
      name,
      projectId: project.id,
      order: nextOrder(projectTasks),
      deadline: toEpochMs(input.deadline, { field: "deadline" }) ?? 0,
      reminderDate: toEpochMs(input.reminderAt, { field: "reminderAt" }) ?? 0,
      remark: input.remark ?? "",
      priority: requirePriority(input.priority) ?? 0,
      estimatePomoNum: requireCount(input.estimatePomoNum, "estimatePomoNum") ?? 0,
      pomodoroInterval: requireCount(input.pomodoroInterval, "pomodoroInterval") ?? 1800,
      tags: tagIds ? tagIds.join(",") : "",
    });

    const push = { tasks: [record] };
    const expectations = [
      {
        collection: "tasks",
        id: record.id,
        fields: { name, projectId: project.id, state: 0, isFinished: false },
      },
    ];
    for (const tag of newTags) {
      push.projects = [...(push.projects ?? []), tag];
      expectations.push({
        collection: "projects",
        id: tag.id,
        fields: { name: tag.name, type: 3000, state: 0 },
      });
    }

    return this.#commit({
      action: "create_task",
      data,
      push,
      expectations,
      dryRun: input.dryRun,
      idempotencyKey: input.idempotencyKey,
    });
  }

  async updateTask(taskId, patch = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const task = this.#requireTask(data, taskId);
    const updates = {};
    if (patch.name !== undefined) updates.name = requireText(patch.name, "name");
    if (patch.projectId !== undefined || patch.projectName !== undefined) {
      const project = this.#resolveProject(data, patch);
      updates.projectId = project.id;
    }
    if (patch.deadline !== undefined) {
      updates.deadline = toEpochMs(patch.deadline, { field: "deadline" });
    }
    if (patch.reminderAt !== undefined) {
      updates.reminderDate = toEpochMs(patch.reminderAt, { field: "reminderAt" });
    }
    if (patch.remark !== undefined) updates.remark = patch.remark ?? "";
    if (patch.priority !== undefined) updates.priority = requirePriority(patch.priority);
    if (patch.estimatePomoNum !== undefined) {
      updates.estimatePomoNum = requireCount(patch.estimatePomoNum, "estimatePomoNum");
    }
    if (patch.pomodoroInterval !== undefined) {
      updates.pomodoroInterval = requireCount(patch.pomodoroInterval, "pomodoroInterval");
    }
    if (patch.order !== undefined) updates.order = Number(patch.order);
    let newTags = [];
    if (patch.tags !== undefined) {
      const resolved = this.#resolveTags(data, patch.tags, {
        createMissing: patch.createMissingTags,
      });
      updates.tags = resolved.ids.join(",");
      newTags = resolved.records;
    }
    if (Object.keys(updates).length === 0) {
      throw new FocusListError("没有要更新的字段");
    }
    const record = { ...task, ...updates, sync: 0 };
    const push = { tasks: [record] };
    const expectations = [{ collection: "tasks", id: task.id, fields: updates }];
    for (const tag of newTags) {
      push.projects = [...(push.projects ?? []), tag];
      expectations.push({
        collection: "projects",
        id: tag.id,
        fields: { name: tag.name, type: 3000, state: 0 },
      });
    }
    return this.#commit({
      action: "update_task",
      data,
      push,
      expectations,
      dryRun: patch.dryRun,
    });
  }

  async completeTask(taskId, { skipRepeat = false, dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const task = this.#requireTask(data, taskId);
    if (task.isFinished) {
      return { ok: true, action: "complete_task", alreadyFinished: true, verified: true, records: [await this.getTask(task.id)] };
    }
    const finished = {
      ...task,
      isFinished: true,
      finishedDate: Date.now(),
      rCycle: 0,
      rUnit: "",
      rValue: "",
      rFirstDeadline: 0,
      sync: 0,
    };
    const next = skipRepeat ? null : buildNextRepetition(task, data);
    const push = { tasks: [finished], subtasks: [] };
    const expectations = [
      { collection: "tasks", id: task.id, fields: { isFinished: true } },
    ];
    if (next) {
      next.task.hasSubtask = next.subtasks.length > 0;
      push.tasks.push(next.task);
      push.subtasks.push(...next.subtasks);
      expectations.push({
        collection: "tasks",
        id: next.task.id,
        fields: { name: next.task.name, deadline: next.task.deadline, state: 0 },
      });
    }
    const result = await this.#commit({
      action: "complete_task",
      data,
      push,
      expectations,
      dryRun,
    });
    if (next) result.nextOccurrence = { taskId: next.task.id, deadline: next.task.deadline };
    return result;
  }

  async uncompleteTask(taskId, { dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const task = this.#requireTask(data, taskId);
    const record = { ...task, isFinished: false, finishedDate: 0, sync: 0 };
    return this.#commit({
      action: "uncomplete_task",
      data,
      push: { tasks: [record] },
      expectations: [{ collection: "tasks", id: task.id, fields: { isFinished: false, finishedDate: 0 } }],
      dryRun,
    });
  }

  async deleteTask(taskId, { dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const task = this.#requireTask(data, taskId);
    const mark = (record) => ({ ...record, state: -1, isDeleted: true, sync: 0 });
    const subtasks = data.subtasks.filter((subtask) => subtask.taskId === task.id && isActive(subtask));
    const pomodoros = data.pomodoros.filter(
      (pomodoro) => pomodoro.taskId === task.id && isActive(pomodoro),
    );
    return this.#commit({
      action: "delete_task",
      data,
      push: { tasks: [mark(task)], subtasks: subtasks.map(mark), pomodoros: pomodoros.map(mark) },
      expectations: [{ collection: "tasks", id: task.id, fields: { state: -1, isDeleted: true } }],
      dryRun,
    });
  }

  async createSubtask(taskId, input = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const replay = await this.#replay("subtask", input.idempotencyKey, data);
    if (replay) return replay;
    const task = this.#requireTask(data, taskId);
    const existing = data.subtasks.filter((subtask) => subtask.taskId === task.id);
    const record = newSubtaskRecord({
      name: requireText(input.name, "name"),
      taskId: task.id,
      order: nextOrder(existing),
      estimatedPomoNum: requireCount(input.estimatedPomoNum, "estimatedPomoNum") ?? 0,
    });
    const push = { subtasks: [record], tasks: [] };
    const expectations = [
      { collection: "subtasks", id: record.id, fields: { name: record.name, taskId: task.id, state: 0 } },
    ];
    if (!task.hasSubtask) {
      push.tasks.push({ ...task, hasSubtask: true, sync: 0 });
      expectations.push({ collection: "tasks", id: task.id, fields: { hasSubtask: true } });
    }
    return this.#commit({
      action: "create_subtask",
      data,
      push,
      expectations,
      dryRun: input.dryRun,
      idempotencyKey: input.idempotencyKey,
    });
  }

  async updateSubtask(subtaskId, patch = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const subtask = data.subtasks.find((candidate) => candidate.id === subtaskId);
    if (!subtask) throw new FocusListError(`子任务不存在：${subtaskId}`);
    if (isDeleted(subtask)) throw new FocusListError(`子任务已删除：${subtaskId}`);
    const updates = {};
    if (patch.name !== undefined) updates.name = requireText(patch.name, "name");
    if (patch.finished !== undefined) {
      updates.isFinished = Boolean(patch.finished);
      updates.finishedDate = patch.finished ? Date.now() : 0;
    }
    if (patch.order !== undefined) updates.order = Number(patch.order);
    if (patch.estimatedPomoNum !== undefined) {
      updates.estimatedPomoNum = requireCount(patch.estimatedPomoNum, "estimatedPomoNum");
    }
    if (Object.keys(updates).length === 0) throw new FocusListError("没有要更新的字段");
    const record = { ...subtask, ...updates, sync: 0 };
    return this.#commit({
      action: "update_subtask",
      data,
      push: { subtasks: [record] },
      expectations: [{ collection: "subtasks", id: subtask.id, fields: updates }],
      dryRun: patch.dryRun,
    });
  }

  async deleteSubtask(subtaskId, { dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const subtask = data.subtasks.find((candidate) => candidate.id === subtaskId);
    if (!subtask) throw new FocusListError(`子任务不存在：${subtaskId}`);
    const record = { ...subtask, state: -1, isDeleted: true, sync: 0 };
    const push = { subtasks: [record], tasks: [] };
    const expectations = [
      { collection: "subtasks", id: subtask.id, fields: { state: -1, isDeleted: true } },
    ];
    const remaining = data.subtasks.filter(
      (candidate) => candidate.taskId === subtask.taskId && isActive(candidate) && candidate.id !== subtask.id,
    );
    const task = data.tasks.find((candidate) => candidate.id === subtask.taskId);
    if (task && remaining.length === 0 && task.hasSubtask) {
      push.tasks.push({ ...task, hasSubtask: false, sync: 0 });
      expectations.push({ collection: "tasks", id: task.id, fields: { hasSubtask: false } });
    }
    return this.#commit({ action: "delete_subtask", data, push, expectations, dryRun });
  }

  // ---------- tags and projects ----------

  async listTags({ includeDeleted = false } = {}) {
    const data = await this.data();
    const counts = new Map();
    for (const task of data.tasks) {
      if (!isActive(task)) continue;
      for (const id of tagIdsOf(task)) {
        const entry = counts.get(id) ?? { activeTasks: 0, finishedTasks: 0 };
        if (task.isFinished) entry.finishedTasks += 1;
        else entry.activeTasks += 1;
        counts.set(id, entry);
      }
    }
    return data.projects
      .filter((project) => project.type === 3000 && (includeDeleted || isActive(project)))
      .sort((a, b) => a.order - b.order)
      .map((tag) => presentTag(tag, counts.get(tag.id) ?? {}));
  }

  async createTag({ name, color, dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const label = requireText(name, "name");
    const duplicate = data.projects.find(
      (project) => project.type === 3000 && isActive(project) && project.name === label,
    );
    if (duplicate) {
      throw new FocusListError(`已存在同名标签：${label}`, { id: duplicate.id });
    }
    const record = newProjectRecord({
      name: label,
      type: 3000,
      color: color ?? "FF7F55",
      order: appendOrder(data.projects.filter((project) => project.type === 3000)),
      orderingRule: ORDERING_RULE.project,
    });
    return this.#commit({
      action: "create_tag",
      data,
      push: { projects: [record] },
      expectations: [
        { collection: "projects", id: record.id, fields: { name: label, type: 3000, state: 0 } },
      ],
      dryRun,
    });
  }

  async updateTag({ tagId, name, color, order, dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const tag = this.#requireRecord(data, tagId, 3000, "标签");
    const updates = {};
    if (name !== undefined) {
      const label = requireText(name, "name");
      const duplicate = data.projects.find(
        (project) =>
          project.type === 3000 && isActive(project) && project.name === label && project.id !== tag.id,
      );
      if (duplicate) throw new FocusListError(`已存在同名标签：${label}`, { id: duplicate.id });
      updates.name = label;
    }
    if (color !== undefined) updates.color = color;
    if (order !== undefined) updates.order = Number(order);
    if (Object.keys(updates).length === 0) throw new FocusListError("没有要更新的字段");
    return this.#commit({
      action: "update_tag",
      data,
      push: { projects: [{ ...tag, ...updates, sync: 0 }] },
      expectations: [{ collection: "projects", id: tag.id, fields: updates }],
      dryRun,
    });
  }

  async deleteTag({ tagId, stripFromTasks = true, dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const tag = this.#requireRecord(data, tagId, 3000, "标签");
    const push = { projects: [{ ...tag, state: -1, sync: 0 }], tasks: [] };
    const expectations = [{ collection: "projects", id: tag.id, fields: { state: -1 } }];
    if (stripFromTasks) {
      for (const task of data.tasks) {
        const ids = tagIdsOf(task);
        if (!ids.includes(tag.id)) continue;
        const remaining = ids.filter((id) => id !== tag.id).join(",");
        push.tasks.push({ ...task, tags: remaining, sync: 0 });
        expectations.push({ collection: "tasks", id: task.id, fields: { tags: remaining } });
      }
    }
    return this.#commit({ action: "delete_tag", data, push, expectations, dryRun });
  }

  async createProject({ name, color, parentId, dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const label = requireText(name, "name");
    const duplicate = data.projects.find(
      (project) => project.type === 1000 && isActive(project) && project.name === label,
    );
    if (duplicate) {
      throw new FocusListError(`已存在同名清单：${label}`, { id: duplicate.id });
    }
    let parent = "";
    if (parentId) {
      const folder = data.projects.find(
        (project) => project.id === parentId && project.type === 2000 && isActive(project),
      );
      if (!folder) throw new FocusListError(`文件夹不存在或已删除：${parentId}`);
      parent = folder.id;
    }
    const record = newProjectRecord({
      name: label,
      color: color ?? "FF7F55",
      parentId: parent,
      order: appendOrder(data.projects.filter((project) => project.type === 1000)),
    });
    return this.#commit({
      action: "create_project",
      data,
      push: { projects: [record] },
      expectations: [
        {
          collection: "projects",
          id: record.id,
          fields: { name: label, type: 1000, state: 0, parentId: parent },
        },
      ],
      dryRun,
    });
  }

  async updateProject({ projectId, name, color, parentId, order, dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const project = this.#requireRecord(data, projectId, 1000, "清单");
    const updates = {};
    if (name !== undefined) {
      const label = requireText(name, "name");
      const duplicate = data.projects.find(
        (candidate) =>
          candidate.type === 1000 &&
          isActive(candidate) &&
          candidate.name === label &&
          candidate.id !== project.id,
      );
      if (duplicate) throw new FocusListError(`已存在同名清单：${label}`, { id: duplicate.id });
      updates.name = label;
    }
    if (color !== undefined) updates.color = color;
    if (order !== undefined) updates.order = Number(order);
    if (parentId !== undefined) {
      if (!parentId) {
        updates.parentId = "";
      } else {
        const folder = data.projects.find(
          (candidate) =>
            candidate.id === parentId && candidate.type === 2000 && isActive(candidate),
        );
        if (!folder) throw new FocusListError(`文件夹不存在或已删除：${parentId}`);
        updates.parentId = folder.id;
      }
    }
    if (Object.keys(updates).length === 0) throw new FocusListError("没有要更新的字段");
    return this.#commit({
      action: "update_project",
      data,
      push: { projects: [{ ...project, ...updates, sync: 0 }] },
      expectations: [{ collection: "projects", id: project.id, fields: updates }],
      dryRun,
    });
  }

  async deleteProject({ projectId, deleteTasks = true, dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const project = this.#requireRecord(data, projectId, 1000, "清单");
    const push = { projects: [{ ...project, state: -1, sync: 0 }], tasks: [], subtasks: [] };
    const expectations = [{ collection: "projects", id: project.id, fields: { state: -1 } }];
    if (deleteTasks) {
      for (const task of data.tasks.filter(
        (candidate) => candidate.projectId === project.id && isActive(candidate),
      )) {
        push.tasks.push({ ...task, state: 1, sync: 0 });
        expectations.push({ collection: "tasks", id: task.id, fields: { state: 1 } });
        for (const subtask of data.subtasks.filter(
          (candidate) => candidate.taskId === task.id && isActive(candidate),
        )) {
          push.subtasks.push({ ...subtask, state: 1, sync: 0 });
          expectations.push({ collection: "subtasks", id: subtask.id, fields: { state: 1 } });
        }
      }
    }
    return this.#commit({ action: "delete_project", data, push, expectations, dryRun });
  }

  // ---------- time blocks (日程) ----------

  async listSchedules({ from, to } = {}) {
    const data = await this.data();
    const start = from
      ? toEpochMs(from, { field: "from", dateOnly: "start" })
      : startOfDay(Date.now());
    const end = to ? toEpochMs(to, { field: "to", dateOnly: "end" }) : endOfDay(Date.now());
    const taskNames = new Map(data.tasks.map((task) => [task.id, task.name]));
    const taskProjects = new Map(data.tasks.map((task) => [task.id, task.projectId]));
    const subtaskNames = new Map(data.subtasks.map((subtask) => [subtask.id, subtask.name]));
    const projectNames = new Map(data.projects.map((project) => [project.id, project.name]));
    projectNames.set(TASKS_PROJECT_ID, TASKS_PROJECT.name);
    return data.schedules
      .filter((schedule) => {
        if (!isActive(schedule)) return false;
        const blockStart = schedule.endDate - scheduleDurationMs(schedule);
        return schedule.endDate > start && blockStart < end;
      })
      .sort((a, b) => a.endDate - b.endDate)
      .map((schedule) =>
        presentSchedule(schedule, {
          taskName: taskNames.get(schedule.taskId) ?? null,
          subtaskName: schedule.subtaskId ? (subtaskNames.get(schedule.subtaskId) ?? null) : null,
          projectName: projectNames.get(taskProjects.get(schedule.taskId)) ?? null,
        }),
      );
  }

  async createSchedule({ taskId, subtaskId, start, end, dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const task = this.#requireTask(data, taskId);
    let subtask = null;
    if (subtaskId) {
      subtask = data.subtasks.find(
        (candidate) =>
          candidate.id === subtaskId && candidate.taskId === task.id && isActive(candidate),
      );
      if (!subtask) throw new FocusListError(`子任务不存在或不属于该任务：${subtaskId}`);
    }
    const startMs = toEpochMs(start, { field: "start" });
    const endMs = toEpochMs(end, { field: "end" });
    if (!startMs || !endMs) throw new FocusListError("start 和 end 必填");
    if (endMs <= startMs) throw new FocusListError("end 必须晚于 start");
    const interval = Math.round((endMs - startMs) / 1000);
    if (interval >= 100000) throw new FocusListError("单个时间块不能超过 27 小时");
    const record = newScheduleRecord({
      taskId: task.id,
      subtaskId: subtask?.id ?? "",
      endDate: endMs,
      interval,
    });
    return this.#commit({
      action: "create_schedule",
      data,
      push: { schedules: [record] },
      expectations: [
        {
          collection: "schedules",
          id: record.id,
          fields: { taskId: task.id, endDate: endMs, interval },
        },
      ],
      dryRun,
    });
  }

  async deleteSchedule(scheduleId, { dryRun = false } = {}) {
    this.#requireWrite();
    const data = await this.data({ force: true });
    const schedule = data.schedules.find((candidate) => candidate.id === scheduleId);
    if (!schedule) throw new FocusListError(`时间块不存在：${scheduleId}`);
    const record = { ...schedule, state: -1, isDeleted: true, sync: 0 };
    return this.#commit({
      action: "delete_schedule",
      data,
      push: { schedules: [record] },
      expectations: [{ collection: "schedules", id: schedule.id, fields: { state: -1 } }],
      dryRun,
    });
  }

  // ---------- internals ----------

  #requireWrite() {
    if (!this.writeEnabled) {
      throw new FocusListError(
        "当前是只读模式。调用 set_write_mode(enabled=true) 打开写入，或用环境变量 FOCUSLIST_WRITE=1 启动。",
      );
    }
  }

  #requireTask(data, taskId) {
    const task = data.tasks.find((candidate) => candidate.id === taskId);
    if (!task) throw new FocusListError(`任务不存在：${taskId}`);
    if (isDeleted(task)) throw new FocusListError(`任务已删除：${taskId}`);
    return task;
  }

  #requireRecord(data, id, type, label) {
    const record = data.projects.find(
      (project) => project.id === id && project.type === type,
    );
    if (!record) throw new FocusListError(`${label}不存在：${id}`);
    if (isDeleted(record)) throw new FocusListError(`${label}已删除：${id}`);
    return record;
  }

  #tagNames(data) {
    return new Map(
      data.projects
        .filter((project) => project.type === 3000)
        .map((tag) => [tag.id, tag.name]),
    );
  }

  // Accepts tag ids or tag names. Unknown names are an error unless
  // createMissing is true, in which case records for them are returned too.
  #resolveTags(data, tags, { createMissing = false } = {}) {
    if (tags === undefined || tags === null) return { ids: null, records: [] };
    const entries = (Array.isArray(tags) ? tags : String(tags).split(","))
      .map((entry) => String(entry).trim())
      .filter(Boolean);
    const active = data.projects.filter(
      (project) => project.type === 3000 && isActive(project),
    );
    const ids = [];
    const records = [];
    for (const entry of entries) {
      const tag =
        active.find((candidate) => candidate.id === entry) ??
        active.find((candidate) => candidate.name === entry);
      if (tag) {
        if (!ids.includes(tag.id)) ids.push(tag.id);
        continue;
      }
      if (!createMissing) {
        throw new FocusListError(
          `标签不存在：${entry}。用 list_tags 查看现有标签，或传 createMissingTags=true 自动创建。`,
        );
      }
      const record = newProjectRecord({
        name: entry,
        type: 3000,
        order: appendOrder([...active, ...records]),
        orderingRule: ORDERING_RULE.project,
      });
      records.push(record);
      ids.push(record.id);
    }
    return { ids, records };
  }

  #resolveProject(data, { projectId, projectName } = {}) {
    if (projectId === TASKS_PROJECT_ID) return TASKS_PROJECT;
    const projects = data.projects.filter(
      (project) => project.type === 1000 && isActive(project),
    );
    if (projectId) {
      const project = projects.find((candidate) => candidate.id === projectId);
      if (!project) throw new FocusListError(`清单不存在或已删除：${projectId}`);
      return project;
    }
    if (projectName) {
      const matches = projects.filter((candidate) => candidate.name === projectName);
      if (matches.length === 0) throw new FocusListError(`没有名为「${projectName}」的清单`);
      if (matches.length > 1) {
        throw new FocusListError(
          `有 ${matches.length} 个清单都叫「${projectName}」，请改用 projectId`,
          { ids: matches.map((project) => project.id) },
        );
      }
      return matches[0];
    }
    return projects.find((project) => project.isDefault) ?? TASKS_PROJECT;
  }

  async #commit({ action, data, push, expectations, dryRun, idempotencyKey }) {
    const counts = Object.fromEntries(
      Object.entries(push).map(([key, records]) => [key, records.length]),
    );
    if (dryRun) {
      return {
        ok: true,
        action,
        dryRun: true,
        wouldPush: counts,
        preview: expectations.map((expectation) => ({
          collection: expectation.collection,
          id: expectation.id,
          fields: expectation.fields,
        })),
      };
    }

    const backup = await this.#backup(data, action);
    const result = await this.client.sync({ timestamp: 0, push });
    const after = await this.data({ force: true });

    const projectNames = new Map(after.projects.map((project) => [project.id, project.name]));
    projectNames.set(TASKS_PROJECT_ID, TASKS_PROJECT.name);
    const taskNames = new Map(after.tasks.map((task) => [task.id, task.name]));
    const taskProjects = new Map(after.tasks.map((task) => [task.id, task.projectId]));
    const mismatches = [];
    const records = [];
    for (const expectation of expectations) {
      const stored = after[expectation.collection].find(
        (candidate) => candidate.id === expectation.id,
      );
      if (!stored) {
        mismatches.push({ ...expectation, problem: "服务端没有这条记录" });
        continue;
      }
      const differing = Object.entries(expectation.fields).filter(
        ([field, value]) => stored[field] !== value,
      );
      if (differing.length > 0) {
        mismatches.push({
          ...expectation,
          problem: "回读字段不一致",
          differing: differing.map(([field, value]) => ({
            field,
            sent: value,
            stored: stored[field],
          })),
        });
      }
      if (expectation.collection === "tasks") {
        records.push(
          presentTask(stored, {
            projectName: projectNames.get(stored.projectId) ?? null,
            tagNames: this.#tagNames(after),
          }),
        );
      } else if (expectation.collection === "projects") {
        records.push(stored.type === 3000 ? presentTag(stored) : presentProject(stored));
      } else if (expectation.collection === "schedules") {
        records.push(
          presentSchedule(stored, {
            taskName: taskNames.get(stored.taskId) ?? null,
            projectName: projectNames.get(taskProjects.get(stored.taskId)) ?? null,
          }),
        );
      } else {
        records.push(presentSubtask(stored));
      }
    }

    if (idempotencyKey) await this.#remember(idempotencyKey, expectations[0].id);

    const response = {
      ok: mismatches.length === 0,
      action,
      dryRun: false,
      pushed: counts,
      backup,
      verified: mismatches.length === 0,
      serverTimestamp: result.timestamp,
      records,
    };
    if (mismatches.length > 0) {
      response.mismatches = mismatches;
      throw new FocusListError("写入已提交，但回读校验不一致", response);
    }
    return response;
  }

  async #backup(data, label) {
    await mkdir(this.backupDir, { recursive: true, mode: 0o700 });
    const file = path.join(this.backupDir, `${label}-${Date.now()}.json`);
    await writeFile(file, JSON.stringify(data, null, 1), { mode: 0o600 });
    await chmod(file, 0o600).catch(() => {});
    const files = (await readdir(this.backupDir))
      .filter((name) => name.endsWith(".json"))
      .sort();
    for (const stale of files.slice(0, Math.max(0, files.length - BACKUP_KEEP))) {
      await unlink(path.join(this.backupDir, stale)).catch(() => {});
    }
    return file;
  }

  async #journal() {
    if (!existsSync(this.idempotencyPath())) return {};
    try {
      return JSON.parse(await readFile(this.idempotencyPath(), "utf8"));
    } catch {
      return {};
    }
  }

  async #remember(key, id) {
    const journal = await this.#journal();
    journal[key] = { id, createdAt: Date.now() };
    for (const [entry, value] of Object.entries(journal)) {
      if (Date.now() - value.createdAt > IDEMPOTENCY_TTL_MS) delete journal[entry];
    }
    await writeFile(this.idempotencyPath(), `${JSON.stringify(journal, null, 2)}\n`, {
      mode: 0o600,
    });
    await chmod(this.idempotencyPath(), 0o600).catch(() => {});
  }

  async #replay(kind, key, data) {
    if (!key) return null;
    const journal = await this.#journal();
    const entry = journal[key];
    if (!entry) return null;
    const collection = kind === "task" ? "tasks" : "subtasks";
    const stored = data[collection].find((candidate) => candidate.id === entry.id);
    if (!stored) return null;
    const projectNames = new Map(data.projects.map((project) => [project.id, project.name]));
    projectNames.set(TASKS_PROJECT_ID, TASKS_PROJECT.name);
    return {
      ok: true,
      action: `create_${kind}`,
      idempotentReplay: true,
      verified: true,
      records: [
        kind === "task"
          ? presentTask(stored, { projectName: projectNames.get(stored.projectId) ?? null })
          : presentSubtask(stored),
      ],
    };
  }
}
