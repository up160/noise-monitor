import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";

const COPY = /^noise-monitor-(\d{4}-\d\d-\d\d)T\d\d-\d\d-\d\dZ$/;
/** Written after the files it lists, so a copy without it is unfinished. */
const CHECKSUMS = "checksums.json";
const DAYS_KEPT = 7;
const WEEKS_KEPT = 4;

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** The measurements and reports in a project folder or a copy of one. Nothing else is copied. */
function resultFiles(root) {
  return ["recordings", "reports"]
    .filter((folder) => existsSync(join(root, folder)))
    .flatMap((folder) =>
      readdirSync(join(root, folder), { recursive: true }).map((name) => join(folder, name)),
    )
    .filter((name) => /^[^.].*\.(csv|html)$/i.test(basename(name)))
    .filter((name) => statSync(join(root, name)).isFile());
}

/** Throw if any file listed in the checksums is missing or different. */
function check(root, checksums) {
  const found = new Set(resultFiles(root));
  const damaged = Object.keys(checksums).filter(
    (name) => !found.has(name) || sha256(readFileSync(join(root, name))) !== checksums[name],
  );
  if (damaged.length) throw new Error(`damaged or missing in the copy: ${damaged.join(", ")}`);
}

const readChecksums = (copy) => JSON.parse(readFileSync(join(copy, CHECKSUMS), "utf8"));

/** Copy files without overwriting any. Returns the checksums of what was read. */
function copyFiles(from, to, names, write = writeFileSync) {
  const checksums = {};
  for (const name of names) {
    const data = readFileSync(join(from, name));
    mkdirSync(dirname(join(to, name)), { recursive: true });
    write(join(to, name), data, { flag: "wx", flush: true });
    checksums[name] = sha256(data);
  }
  return checksums;
}

/** Do the work of filling a new folder. If it fails, remove the folder. */
function fill(folder, work) {
  try {
    work();
  } catch (error) {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // The first error says more, as when the disk was unplugged.
    }
    throw error;
  }
}

/** Of these copies, those that are not the newest of one of the latest days or weeks. */
export function expiredCopies(names) {
  const newestFirst = [...names].sort().reverse();
  const day = (name) => Date.parse(COPY.exec(name)[1]) / 86400000;
  // Day 0, 1 January 1970, was a Thursday. Weeks start on a Monday.
  const week = (name) => Math.floor((day(name) + 3) / 7);
  const newestOfEach = (period, count) =>
    newestFirst
      .filter((name, index) => index === 0 || period(name) !== period(newestFirst[index - 1]))
      .slice(0, count);
  const kept = [...newestOfEach(day, DAYS_KEPT), ...newestOfEach(week, WEEKS_KEPT)];
  return newestFirst.filter((name) => !kept.includes(name));
}

/**
 * Copy the results in `project` to a new dated folder in `folder`, check them, then remove
 * expired and unfinished copies. Returns the copy's path and its number of files.
 */
export function makeCopy(project, folder, write = writeFileSync) {
  // Creating it could fill the main disk when the disk it belongs to is not connected.
  if (!existsSync(folder)) throw new Error(`${folder} is not there. Is its disk connected?`);
  const [inside, outside] = [folder, project].map((path) => realpathSync.native(path) + sep);
  if (inside.startsWith(outside)) throw new Error(`${folder} is inside the project folder`);
  const names = resultFiles(project);
  // Copies of nothing would in time replace the good ones.
  if (!names.some((name) => name.startsWith("recordings"))) {
    throw new Error("there are no readings in recordings");
  }

  const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
  const copy = join(folder, `noise-monitor-${stamp}Z`);
  mkdirSync(copy);
  fill(copy, () => {
    const checksums = copyFiles(project, copy, names, write);
    write(join(copy, CHECKSUMS), JSON.stringify(checksums, null, 2), { flag: "wx", flush: true });
    check(copy, readChecksums(copy));
  });

  const copies = readdirSync(folder).filter((name) => COPY.test(name));
  const finished = copies.filter((name) => existsSync(join(folder, name, CHECKSUMS)));
  const expired = expiredCopies(finished);
  for (const name of copies.filter((each) => !finished.includes(each) || expired.includes(each))) {
    rmSync(join(folder, name), { recursive: true });
  }
  return { copy, count: names.length };
}

/** Put a copy into an empty or new folder. A damaged copy is refused. Returns its number of files. */
export function restoreCopy(copy, folder) {
  const checksums = readChecksums(copy);
  check(copy, checksums);
  mkdirSync(folder, { recursive: true });
  if (readdirSync(folder).length) throw new Error(`${folder} is not empty`);
  const names = Object.keys(checksums);
  fill(folder, () => {
    copyFiles(copy, folder, names);
    check(folder, checksums);
  });
  return names.length;
}
