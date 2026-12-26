/** 今天的额度用量存在 DATA_DIR/quota.json，重启后接着算。每 5 秒及退出时检查是否有变更（index.ts）。 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DATA_DIR = process.env.DATA_DIR || join(process.cwd(), ".data");
const FILE = join(DATA_DIR, "quota.json");

export function readQuotaFile<T>(): T | null {
  try {
    return JSON.parse(readFileSync(FILE, "utf8")) as T;
  } catch {
    return null;
  }
}

/** 先写临时文件再改名：写到一半断电，也不会留下半个文件。 */
export function tryWriteQuotaFile(usage: unknown): boolean {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(`${FILE}.tmp`, JSON.stringify(usage));
    renameSync(`${FILE}.tmp`, FILE);
    return true;
  } catch (error) {
    console.error("[quota] quota.json 写入失败", error);
    return false;
  }
}

export function writeQuotaFile(usage: unknown): void {
  tryWriteQuotaFile(usage);
}
