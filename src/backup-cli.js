import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { makeCopy, restoreCopy } from "./backup.js";

const CONFIG = "config.json";
const files = (count) => `${count} file${count === 1 ? "" : "s"}`;

/** Copy the results to the folder set in the config. Fails if none is set, so a schedule shows it. */
function backUp() {
  const config = existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, "utf8")) : {};
  const backupFolder = config?.backupFolder;
  if (!backupFolder)
    throw new Error(`nothing was copied: ${resolve(CONFIG)} does not set backupFolder`);
  const { copy, count, warnings } = makeCopy(".", backupFolder);
  for (const warning of warnings) console.error(`Warning: ${warning}`);
  return `Copied ${files(count)} to ${copy}`;
}

const [command, copy, folder, ...rest] = process.argv.slice(2);
const restoring = command === "restore" && folder !== undefined && rest.length === 0;
if (command !== undefined && !restoring) {
  console.error("Usage: node src/backup-cli.js [restore <copy> <empty folder>]");
  process.exitCode = 2;
} else {
  try {
    console.log(restoring ? `Restored ${files(restoreCopy(copy, folder))} to ${folder}` : backUp());
  } catch (error) {
    console.error(`${restoring ? "Restore" : "Backup"} failed: ${error.message}`);
    process.exitCode = 1;
  }
}
