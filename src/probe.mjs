// Read-only probe: log in, run one full sync (timestamp = 0, nothing pushed),
// and report the record shapes the server returns. Nothing is written to the
// account; the raw response is saved locally for later analysis.

import { writeFile, chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import { FocusListClient, defaultStateDir } from "./client.mjs";

const COLLECTIONS = ["projects", "tasks", "subtasks", "pomodoros", "schedules"];

function fieldUnion(records) {
  const fields = new Map();
  for (const record of records) {
    for (const [key, value] of Object.entries(record)) {
      const type = value === null ? "null" : typeof value;
      if (!fields.has(key)) fields.set(key, { types: new Set(), count: 0 });
      const entry = fields.get(key);
      entry.types.add(type);
      entry.count += 1;
    }
  }
  return [...fields.entries()].map(([key, entry]) => ({
    key,
    types: [...entry.types].sort(),
    present: entry.count,
  }));
}

const stateDir = defaultStateDir();
const client = new FocusListClient({ stateDir });
await client.init();

const session = await client.ensureSession();
console.log(`登录成功：name=${session.name} uid=${session.uid}`);

const result = await client.sync({ timestamp: 0 });
console.log(`status=${result.status} timestamp=${result.timestamp}`);
console.log(`响应字段：${Object.keys(result).sort().join(", ")}`);

for (const collection of COLLECTIONS) {
  const records = result[collection];
  if (!Array.isArray(records)) {
    console.log(`\n[${collection}] 不是数组（${typeof records}）`);
    continue;
  }
  console.log(`\n[${collection}] ${records.length} 条`);
  if (records.length === 0) continue;
  for (const field of fieldUnion(records)) {
    console.log(
      `  ${field.key.padEnd(20)} ${field.types.join("|").padEnd(12)} ${field.present}/${records.length}`,
    );
  }
  console.log("  样例：", JSON.stringify(records[0]));
}

await mkdir(stateDir, { recursive: true, mode: 0o700 });
const file = path.join(stateDir, `probe-${Date.now()}.json`);
await writeFile(file, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
await chmod(file, 0o600).catch(() => {});
console.log(`\n原始响应已保存：${file}`);
