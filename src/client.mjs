// 专注清单 (Focus To-Do) sync API client.
//
// Protocol facts come from the shipped app bundle
// (/Applications/WebPomodoro.app, v7.3, bundle id com.macpomodoro):
//   login  POST {base}v63/user/login  {account, password, client}
//          -> {status, acct, pid, uid, name, jsessionId, portrait,
//              avatarTimestamp, expiredDate}
//   sync   POST {base}v64/sync
//          {timestamp, clientId, client, projects[], tasks[], subtasks[],
//           pomodoros[], schedules[], acct, name, pid, uid}
//          -> {status, timestamp, projects[], tasks[], subtasks[],
//              pomodoros[], schedules[], acct?, jsessionId?, ...}
//   status 0 = ok, -1 / -2 = session invalid (the app logs out)
// The app sends these as jQuery-encoded form data with cookies; this client
// reproduces that encoding so the server sees the same request shape.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);

export const DEFAULT_BASE_URL = "https://www.focustodo.net/";
export const FALLBACK_BASE_URLS = ["https://app.hk1.focustodo.net/"];
export const CLIENT_NAME = "osx"; // app's platform string for macOS
const KEYCHAIN_SERVICE = "focuslist-mcp";
const KEYCHAIN_ACCOUNT_SERVICE = "focuslist-mcp-account";
const COLLECTIONS = ["projects", "tasks", "subtasks", "pomodoros", "schedules"];

export class FocusListError extends Error {
  constructor(message, { code = "focuslist_error", details } = {}) {
    super(message);
    this.name = "FocusListError";
    this.code = code;
    this.details = details;
  }
}

/** jQuery `$.param` compatible form encoding (nested objects use a[b][c]). */
export function jqueryParam(obj) {
  const pairs = [];
  const add = (key, value) => {
    pairs.push(
      `${encodeURIComponent(key)}=${encodeURIComponent(value == null ? "" : value)}`,
    );
  };
  const build = (prefix, value) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        const isObject = typeof item === "object" && item !== null;
        build(`${prefix}[${isObject ? index : ""}]`, item);
      });
      return;
    }
    if (typeof value === "object" && value !== null) {
      for (const name of Object.keys(value)) build(`${prefix}[${name}]`, value[name]);
      return;
    }
    add(prefix, value);
  };
  for (const key of Object.keys(obj)) build(key, obj[key]);
  return pairs.join("&").replace(/%20/g, "+");
}

async function readKeychain(service, account) {
  const args = ["find-generic-password", "-s", service, "-w"];
  if (account) args.push("-a", account);
  try {
    const { stdout } = await execFileAsync("security", args);
    return stdout.replace(/\n$/, "");
  } catch (cause) {
    throw new FocusListError(
      `Keychain 中没有 ${service} 的凭据。先运行 bin/set-credentials.sh。`,
      { code: "credentials_missing", details: String(cause.stderr || cause.message) },
    );
  }
}

export async function loadCredentials() {
  const account = await readKeychain(KEYCHAIN_ACCOUNT_SERVICE, KEYCHAIN_SERVICE);
  const password = await readKeychain(KEYCHAIN_SERVICE, account);
  return { account, password };
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function defaultStateDir() {
  // state/ sits next to the code, wherever the repo was cloned, unless
  // FOCUSLIST_STATE_DIR points somewhere else.
  return process.env.FOCUSLIST_STATE_DIR || path.join(REPO_ROOT, "state");
}

export class FocusListClient {
  constructor({
    baseUrl = process.env.FOCUSLIST_BASE_URL || DEFAULT_BASE_URL,
    stateDir = defaultStateDir(),
    credentials,
    timeoutMs = 300000,
  } = {}) {
    this.baseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    this.stateDir = stateDir;
    this.credentials = credentials || null;
    this.timeoutMs = timeoutMs;
    this.session = null;
    this.clientId = null;
  }

  sessionPath() {
    return path.join(this.stateDir, "session.json");
  }

  clientPath() {
    return path.join(this.stateDir, "client.json");
  }

  async init() {
    await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    await chmod(this.stateDir, 0o700).catch(() => {});
    if (existsSync(this.clientPath())) {
      const saved = JSON.parse(await readFile(this.clientPath(), "utf8"));
      this.clientId = saved.clientId;
    } else {
      this.clientId = `${CLIENT_NAME}-${randomUUID()}`;
      await this.#writePrivate(this.clientPath(), { clientId: this.clientId });
    }
    if (existsSync(this.sessionPath())) {
      this.session = JSON.parse(await readFile(this.sessionPath(), "utf8"));
    }
    return this;
  }

  async #writePrivate(file, value) {
    await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    await chmod(file, 0o600).catch(() => {});
  }

  #cookieHeader() {
    if (!this.session) return "";
    return Object.entries(this.session.cookies || {})
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  async #post(pathname, fields) {
    const url = `${this.baseUrl}${pathname}`;
    const headers = {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      "x-requested-with": "XMLHttpRequest",
      accept: "*/*",
    };
    const cookie = this.#cookieHeader();
    if (cookie) headers.cookie = cookie;
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: jqueryParam(fields),
      redirect: "manual",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const setCookies = response.headers.getSetCookie?.() ?? [];
    for (const raw of setCookies) {
      const [pair] = raw.split(";");
      const index = pair.indexOf("=");
      if (index > 0 && this.session) {
        this.session.cookies[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
      }
    }
    const text = await response.text();
    if (!response.ok) {
      throw new FocusListError(`${pathname} 返回 HTTP ${response.status}`, {
        code: "http_error",
        details: text.slice(0, 400),
      });
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new FocusListError(`${pathname} 返回的不是 JSON`, {
        code: "bad_response",
        details: text.slice(0, 400),
      });
    }
    return parsed;
  }

  async login() {
    if (!this.credentials) this.credentials = await loadCredentials();
    const result = await this.#post("v63/user/login", {
      account: this.credentials.account,
      password: this.credentials.password,
      client: CLIENT_NAME,
    });
    if (result.status < 0) {
      throw new FocusListError("登录失败：账号或密码错误", {
        code: "login_rejected",
        details: { status: result.status, errMsg: result.errMsg },
      });
    }
    this.session = {
      account: this.credentials.account,
      cookies: {
        ACCT: result.acct,
        PID: result.pid,
        UID: result.uid,
        NAME: result.name,
        JSESSIONID: result.jsessionId,
      },
      name: result.name,
      uid: result.uid,
      expiredDate: result.expiredDate ?? null,
      loggedInAt: new Date().toISOString(),
    };
    await this.#writePrivate(this.sessionPath(), this.session);
    return {
      name: result.name,
      uid: result.uid,
      expiredDate: result.expiredDate ?? null,
    };
  }

  async ensureSession() {
    if (!this.session?.cookies?.ACCT) await this.login();
    return this.session;
  }

  /**
   * One sync round trip.
   *
   * The server requires all five collections to be present, each encoded as a
   * JSON string (`tasks=[{...}]`); omitting any of them answers {status:-9}.
   *
   * @param {object} options
   * @param {number} options.timestamp  last known server timestamp; 0 = full pull
   * @param {object} [options.push]     records to push, keyed by collection
   */
  async sync({ timestamp = 0, push = {} } = {}) {
    await this.ensureSession();
    const fields = {
      timestamp,
      clientId: this.clientId,
      client: CLIENT_NAME,
    };
    for (const collection of COLLECTIONS) {
      fields[collection] = JSON.stringify(push[collection] ?? []);
    }
    fields.acct = this.session.cookies.ACCT;
    fields.name = this.session.cookies.NAME;
    fields.pid = this.session.cookies.PID;
    fields.uid = this.session.cookies.UID;

    const result = await this.#post("v64/sync", fields);
    if (result.status === -1 || result.status === -2) {
      this.session = null;
      throw new FocusListError("会话失效，需要重新登录", {
        code: "session_invalid",
        details: { status: result.status },
      });
    }
    if (result.status !== 0) {
      throw new FocusListError(`同步失败，status=${result.status}`, {
        code: "sync_failed",
        details: { status: result.status, keys: Object.keys(result) },
      });
    }
    if (result.acct) this.session.cookies.ACCT = result.acct;
    if (result.jsessionId) this.session.cookies.JSESSIONID = result.jsessionId;
    await this.#writePrivate(this.sessionPath(), this.session);
    return result;
  }
}
