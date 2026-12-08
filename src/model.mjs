// Data model for 专注清单 (Focus To-Do) records.
// Field names, templates and repeat rules follow the shipped app's own code
// (taskManager.newTask, subtaskManager.newSubtask, getNextRepetitionDate).

import { randomUUID } from "node:crypto";

export const COLLECTIONS = ["projects", "tasks", "subtasks", "pomodoros", "schedules"];

export const PRIORITY = { none: 0, low: 1, medium: 2, high: 3 };
export const PRIORITY_LABEL = { 0: "none", 1: "low", 2: "medium", 3: "high" };

export const PROJECT_TYPE = {
  1000: "project",
  2000: "folder",
  3000: "tag",
  4000: "today",
  4001: "tomorrow",
  4002: "scheduled",
  4003: "someday",
  4004: "next7Days",
  4006: "overdue",
  4007: "thisWeek",
  5000: "priorityNone",
  5001: "priorityLow",
  5002: "priorityMedium",
  5003: "priorityHigh",
  7000: "all",
  7001: "calendar",
  7002: "search",
  7003: "history",
  7005: "tasks",
};

export const projectTypeLabel = (type) => PROJECT_TYPE[type] ?? `type:${type}`;

// The app's built-in "任务" list. Tasks can live in it, but the server's
// projects collection has no record for it, so it is modelled here.
export const TASKS_PROJECT_ID = "id-task-tasks";
export const TASKS_PROJECT = {
  id: TASKS_PROJECT_ID,
  name: "任务",
  type: 7005,
  color: "",
  order: -1000,
  parentId: "",
  state: 0,
  isDefault: false,
  isDeleted: false,
};

export const builtinProjectName = (id) => (id === TASKS_PROJECT_ID ? TASKS_PROJECT.name : null);

export const ORDERING_RULE = { project: 0, deadline: 1, priority: 2, customized: 3 };

// Projects, folders and tags are one collection; `type` tells them apart.
// Mirrors the app's projectManager.newProject.
export const newProjectRecord = (overrides = {}) => ({
  id: newId(),
  objType: "PROJECT",
  creationDate: Date.now(),
  state: 0,
  name: "",
  order: 0,
  color: "FF7F55",
  isDefault: false,
  parentId: "",
  orderingRule: ORDERING_RULE.customized,
  type: 1000,
  imageName: "",
  expanded: true,
  sync: 0,
  ...overrides,
});

/** Order that places a new record below the existing ones. */
export function appendOrder(records) {
  const orders = records.filter(isActive).map((record) => record.order);
  return orders.length === 0 ? 10000 : Math.max(...orders) + 10000;
}

export const tagIdsOf = (task) => String(task.tags || "").split(",").filter(Boolean);

export const newId = () => randomUUID().toUpperCase();

export const newTaskRecord = (overrides = {}) => ({
  id: newId(),
  objType: "TASK",
  creationDate: Date.now(),
  name: "",
  state: 0,
  estimatePomoNum: 0,
  actualPomoNum: 0,
  pomodoroInterval: 1800,
  projectId: "",
  deadline: 0,
  isFinished: false,
  finishedDate: 0,
  reminderDate: 0,
  rCycle: 0,
  rFirstDeadline: 0,
  rUnit: "",
  rValue: "",
  rId: "",
  rStartDate: 0,
  rEndDate: 0,
  reminders: "",
  remark: "",
  order: 0,
  hasSubtask: false,
  isExpanded: false,
  priority: 0,
  tags: "",
  sync: 0,
  ...overrides,
});

export const newSubtaskRecord = (overrides = {}) => ({
  id: newId(),
  objType: "SUBTASK",
  creationDate: Date.now(),
  name: "",
  state: 0,
  estimatedPomoNum: 0,
  taskId: "",
  isFinished: false,
  finishedDate: 0,
  order: 0,
  sync: 0,
  ...overrides,
});

// A Schedule is the app's calendar time block: endDate is the end of the block
// and interval is its length in seconds (the app computes start = end - length).
export const newScheduleRecord = (overrides = {}) => ({
  id: newId(),
  objType: "SCHEDULE",
  creationDate: Date.now(),
  state: 0,
  endDate: Date.now(),
  interval: 0,
  isAllDay: false,
  subtaskId: "",
  taskId: "",
  sync: 0,
  ...overrides,
});

export const scheduleDurationMs = (schedule) => {
  const interval = Number(schedule.interval) || 0;
  if (interval <= 0) return 0;
  return interval < 100000 ? interval * 1000 : interval;
};

export const isActive = (record) => record.state === 0;
export const isDeleted = (record) => record.state !== 0;

export const startOfDay = (ms) => {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

export const endOfDay = (ms) => {
  const date = new Date(ms);
  date.setHours(23, 59, 59, 999);
  return date.getTime();
};

const addDays = (ms, days) => {
  const date = new Date(ms);
  date.setDate(date.getDate() + days);
  return date.getTime();
};

const startOfMonth = (ms) => {
  const date = new Date(ms);
  date.setDate(1);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

const endOfMonth = (ms) => {
  const date = new Date(ms);
  date.setMonth(date.getMonth() + 1, 0);
  date.setHours(23, 59, 59, 999);
  return date.getTime();
};

const addMonths = (ms, months) => {
  const date = new Date(ms);
  date.setMonth(date.getMonth() + months);
  return date.getTime();
};

const addYears = (ms, years) => {
  const date = new Date(ms);
  date.setFullYear(date.getFullYear() + years);
  return date.getTime();
};

/**
 * Next deadline of a repeating task, mirroring the app's getNextRepetitionDate.
 * `from` is the current deadline (epoch ms).
 */
export function nextRepetitionDate(task, from) {
  const base = endOfDay(from);
  switch (task.rUnit) {
    case "days":
      return addDays(base, task.rCycle);
    case "weeks": {
      const days = String(task.rValue)
        .split(",")
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value));
      if (days.length === 0) return addDays(base, 7 * task.rCycle);
      if (days[0] === 0) {
        days.shift();
        days.push(7);
      }
      days.push(days[0] + 7 * task.rCycle);
      let weekday = new Date(base).getDay();
      if (weekday === 0) weekday = 7;
      const next = days.find((value) => value > weekday);
      return addDays(base, next === undefined ? 0 : next - weekday);
    }
    case "months": {
      const first = startOfMonth(task.rFirstDeadline || from);
      const offset = (task.rFirstDeadline || from) - first;
      const target = addMonths(startOfMonth(base), task.rCycle);
      const limit = endOfMonth(target);
      const value = target + offset;
      return value > limit ? limit : value;
    }
    default:
      return addYears(base, task.rCycle);
  }
}

/** Order for a new record in a project: smallest order in it minus 10000. */
export function nextOrder(records) {
  const orders = records.filter(isActive).map((record) => record.order);
  return orders.length === 0 ? -10000 : Math.min(...orders) - 10000;
}

/**
 * The next occurrence of a repeating task, or null when the task does not
 * repeat. Mirrors the app's generateNextRepetitionTask.
 */
export function buildNextRepetition(task, data) {
  if (!task.rCycle || task.rCycle <= 0) return null;
  const todayStart = startOfDay(Date.now());
  let deadline = task.deadline || Date.now();
  let guard = 0;
  do {
    deadline = nextRepetitionDate(task, deadline);
    guard += 1;
  } while (deadline < todayStart && guard < 1000);

  const projectTasks = data.tasks.filter((candidate) => candidate.projectId === task.projectId);
  const record = newTaskRecord({
    name: task.name,
    projectId: task.projectId,
    deadline,
    reminderDate: task.reminderDate
      ? task.reminderDate + (endOfDay(deadline) - endOfDay(task.deadline || Date.now()))
      : 0,
    estimatePomoNum: task.estimatePomoNum,
    rCycle: task.rCycle,
    rFirstDeadline: task.rFirstDeadline,
    rUnit: task.rUnit,
    rValue: task.rValue,
    rId: task.rId || newId(),
    tags: task.tags,
    remark: task.remark,
    priority: task.priority,
    pomodoroInterval: task.pomodoroInterval,
    order: nextOrder(projectTasks),
  });

  const subtasks = data.subtasks
    .filter((subtask) => subtask.taskId === task.id && isActive(subtask))
    .map((subtask) =>
      newSubtaskRecord({ name: subtask.name, order: subtask.order, taskId: record.id }),
    );

  return { task: record, subtasks };
}

/**
 * Accepts epoch milliseconds, an ISO 8601 datetime, or a plain date
 * (YYYY-MM-DD). A plain date becomes the start or the end of that day in local
 * time, depending on `dateOnly`. Returns epoch ms.
 */
export function toEpochMs(value, { field = "value", dateOnly = "end" } = {}) {
  if (value === null || value === undefined || value === "") return 0;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${field} 不是有效的时间戳`);
    return value;
  }
  const text = String(value).trim();
  if (/^\d{10,15}$/.test(text)) return Number(text);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [year, month, day] = text.split("-").map(Number);
    const ms = new Date(year, month - 1, day).getTime();
    return dateOnly === "start" ? startOfDay(ms) : endOfDay(ms);
  }
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) throw new Error(`${field} 无法解析为时间：${text}`);
  return parsed.getTime();
}

export const toIso = (ms) => (ms ? new Date(ms).toISOString() : null);

export function presentSubtask(subtask) {
  return {
    id: subtask.id,
    name: subtask.name,
    taskId: subtask.taskId,
    finished: Boolean(subtask.isFinished),
    finishedAt: toIso(subtask.finishedDate),
    estimatedPomoNum: subtask.estimatedPomoNum ?? 0,
    order: subtask.order,
    deleted: isDeleted(subtask),
  };
}

export function presentTask(task, { projectName = null, subtasks = null, tagNames = null } = {}) {
  const ids = tagIdsOf(task);
  return {
    id: task.id,
    name: task.name,
    projectId: task.projectId,
    projectName,
    deleted: isDeleted(task),
    finished: Boolean(task.isFinished),
    finishedAt: toIso(task.finishedDate),
    createdAt: toIso(task.creationDate),
    deadline: toIso(task.deadline),
    reminderAt: toIso(task.reminderDate),
    priority: task.priority,
    priorityLabel: PRIORITY_LABEL[task.priority] ?? String(task.priority),
    estimatePomoNum: task.estimatePomoNum,
    actualPomoNum: task.actualPomoNum,
    pomodoroInterval: task.pomodoroInterval,
    remark: task.remark,
    tags: ids,
    ...(tagNames ? { tagNames: ids.map((id) => tagNames.get(id) ?? id) } : {}),
    repeat: task.rCycle
      ? {
          cycle: task.rCycle,
          unit: task.rUnit,
          value: task.rValue,
          firstDeadline: toIso(task.rFirstDeadline),
          seriesId: task.rId || null,
        }
      : null,
    order: task.order,
    hasSubtask: Boolean(task.hasSubtask),
    ...(subtasks ? { subtasks: subtasks.map(presentSubtask) } : {}),
  };
}

export function presentTag(tag, counts = {}) {
  return {
    id: tag.id,
    name: tag.name,
    color: tag.color,
    order: tag.order,
    deleted: isDeleted(tag),
    ...counts,
  };
}

export function presentSchedule(schedule, { taskName = null, subtaskName = null, projectName = null } = {}) {
  const duration = scheduleDurationMs(schedule);
  return {
    id: schedule.id,
    taskId: schedule.taskId,
    taskName,
    subtaskId: schedule.subtaskId || null,
    subtaskName,
    projectName,
    start: toIso(schedule.endDate - duration),
    end: toIso(schedule.endDate),
    minutes: Math.round(duration / 60000),
    deleted: isDeleted(schedule),
  };
}

export function presentProject(project, counts = {}) {
  return {
    id: project.id,
    name: project.name,
    type: project.type,
    typeLabel: projectTypeLabel(project.type),
    color: project.color,
    order: project.order,
    parentId: project.parentId || null,
    deleted: isDeleted(project),
    isDefault: Boolean(project.isDefault),
    ...counts,
  };
}
