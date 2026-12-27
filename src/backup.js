import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";

const RESULTS = ["recordings", "reports"];
const CHECKSUMS = "checksums.json";
const COPY = /^noise-monitor-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)Z$/;
/** Added to an expired copy's name before it is deleted, so what is left of it never counts as a copy. */
const EXPIRED = "-expired";
const DAYS_KEPT = 7;
const WEEKS_KEPT = 4;
/** A backup's working folder. Only one can exist, so it also stops two running at once. */
const UNFINISHED = "noise-monitor-unfinished";
/** One this old was left by a backup that was cut off. */
const STALE_HOURS = 6;

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** The name of a copy made at this time. */
const nameAt = (time) =>
  `noise-monitor-${new Date(time).toISOString().slice(0, 19).replaceAll(":", "-")}Z`;

/** Whether this tool could have given a copy this name. Date.parse alone accepts 30 February. */
function isCopy(name) {
  const [, date, ...time] = COPY.exec(name) ?? [];
  const made = Date.parse(`${date}T${time.join(":")}Z`);
  return !Number.isNaN(made) && nameAt(made) === name;
}

/** The day a copy was made, in days since 1 January 1970. */
const dayOf = (name) => Date.parse(COPY.exec(name)[1]) / 86400000;
const isLeftover = (name) => name.endsWith(EXPIRED) && isCopy(name.slice(0, -EXPIRED.length));

/** The measurements and reports in a project folder or a copy of one. Links inside are not followed. */
function resultFiles(root, onLink = () => {}) {
  // Not readdirSync's own `recursive`, which goes into links to folders.
  const list = (folder) =>
    readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
      const name = join(folder, entry.name);
      if (entry.isSymbolicLink()) onLink(name);
      if (entry.isDirectory()) return list(name);
      return entry.isFile() && /^[^.].*\.(csv|html)$/i.test(entry.name) ? [name] : [];
    });
  const names = RESULTS.filter((name) => existsSync(join(root, name))).flatMap(list);
  // Copies of nothing would in time replace the good ones.
  if (!names.some((name) => name.startsWith("recordings"))) {
    throw new Error("there are no readings in recordings");
  }
  return names;
}

/** Throw unless the results in a folder are exactly those listed. */
function check(root, checksums) {
  const found = new Set(resultFiles(root));
  const wrong = [...new Set([...Object.keys(checksums), ...found])].filter(
    (name) => !found.has(name) || sha256(readFileSync(join(root, name))) !== checksums[name],
  );
  if (wrong.length) throw new Error(`damaged, missing or not listed: ${wrong.sort().join(", ")}`);
}

const readChecksums = (copy) => JSON.parse(readFileSync(join(copy, CHECKSUMS), "utf8"));

/** Copy files without overwriting any. Returns the checksums of what was read. */
function copyFiles(from, to, names, write) {
  const checksums = {};
  for (const name of names) {
    const { mode } = statSync(join(from, name));
    const data = readFileSync(join(from, name));
    mkdirSync(dirname(join(to, name)), { recursive: true });
    write(join(to, name), data, { flag: "wx", flush: true, mode });
    checksums[name] = sha256(data);
  }
  return checksums;
}

/** Of these copies, those that are not the newest of one of the latest days or weeks. */
export function expiredCopies(names) {
  const newestFirst = [...names].sort().reverse();
  // Day 0 was a Thursday. Weeks start on a Monday.
  const weekOf = (name) => Math.floor((dayOf(name) + 3) / 7);
  const newestOfEach = (period, count) =>
    newestFirst
      .filter((name, index) => index === 0 || period(name) !== period(newestFirst[index - 1]))
      .slice(0, count);
  const kept = [...newestOfEach(dayOf, DAYS_KEPT), ...newestOfEach(weekOf, WEEKS_KEPT)];
  return newestFirst.filter((name) => !kept.includes(name));
}

/** The real path of a file or folder, ending in a separator so that it only starts with its parents'. */
const real = (path) => realpathSync.native(path) + sep;

/** Why removing the folder at this real path would, or could, delete any of these results, if so. */
function reasonToKeep(folder, project, results) {
  for (const name of results) {
    let place;
    try {
      place = real(join(project, name));
    } catch {
      return `${name} is a link that cannot be followed, so it may lead there. Mend or delete the link`;
    }
    if (place.startsWith(folder)) {
      return (
        `${name} is in it, or links into it, so originals would be deleted. ` +
        "Copy them out and use that copy instead"
      );
    }
  }
}

function startWork(folder, whyKeep) {
  const work = join(folder, UNFINISHED);
  const age = Date.now() - statSync(work, { throwIfNoEntry: false })?.mtimeMs;
  try {
    if (Math.abs(age) >= STALE_HOURS * 3600000) {
      const reason = whyKeep(UNFINISHED);
      if (reason) throw new Error(`${UNFINISHED} could not be removed: ${reason}`);
      rmSync(work, { recursive: true, force: true });
    }
    mkdirSync(work, { mode: 0o700 });
  } catch (error) {
    // Another run made its own folder first, or began its copy while this one cleared an old folder.
    if (error.code !== "EEXIST" && error.code !== "ENOTEMPTY") throw error;
    throw new Error(
      `another backup is running, or was cut off in the last ${STALE_HOURS} hours. ` +
        `If none is running, delete ${work}`,
      { cause: error },
    );
  }
  return work;
}

/**
 * Copy the results in `project` to a new dated folder in `folder`, then remove expired copies.
 * A copy is made and checked in the working folder, and gets its dated name only then. Returns
 * the copy's path, its number of files and any warnings.
 */
export function makeCopy(project, folder, write = writeFileSync) {
  // Creating it could fill the main disk when the disk it belongs to is not connected.
  if (!existsSync(folder)) throw new Error(`${folder} is not there. Is its disk connected?`);
  const originals = [project, ...RESULTS.map((name) => join(project, name)).filter(existsSync)];
  if (originals.some((path) => real(folder).startsWith(real(path)))) {
    throw new Error(`${folder} must be outside the project, its recordings and its reports`);
  }
  const warnings = [];
  const links = [];
  const names = resultFiles(project, (link) => links.push(link));
  warnings.push(...links.map((link) => `${link} is a link, so it was not copied`));
  const isThere = (name) => lstatSync(join(project, name), { throwIfNoEntry: false });
  const results = [...RESULTS.filter(isThere), ...links];
  const whyKeep = (name) => reasonToKeep(real(folder) + name + sep, project, results);

  const work = startWork(folder, whyKeep);
  try {
    const name = nameAt(Date.now());
    if (existsSync(join(folder, name))) {
      throw new Error(`${name} was made in this same second. Run it again`);
    }
    const unchecked = join(work, name);
    mkdirSync(unchecked, { mode: 0o700 });
    const checksums = copyFiles(project, unchecked, names, write);
    write(join(unchecked, CHECKSUMS), JSON.stringify(checksums, null, 2), { flush: true });
    check(unchecked, readChecksums(unchecked));
    renameSync(unchecked, join(folder, name));

    // Only real folders: this tool never makes a file or a link with these names.
    const folders = readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    const copies = folders.filter(isCopy);
    const later = copies.filter((each) => each > name).length;
    if (later) {
      warnings.push(
        `${later} cop${later === 1 ? "y is" : "ies are"} dated later than this one, ` +
          "so the clock is or was wrong. They are kept: if their dates are wrong, you can delete them by hand",
      );
    }
    const expired = expiredCopies(copies.filter((each) => each <= name));
    for (const each of [...folders.filter(isLeftover), ...expired]) {
      const leftover = isLeftover(each) ? each : each + EXPIRED;
      try {
        const reason = whyKeep(each);
        if (reason) throw new Error(reason);
        if (each !== leftover) renameSync(join(folder, each), join(folder, leftover));
        rmSync(join(folder, leftover), { recursive: true });
      } catch (error) {
        warnings.push(`${each} could not be removed: ${error.message}`);
      }
    }
    return { copy: join(folder, name), count: names.length, warnings };
  } finally {
    try {
      rmSync(work, { recursive: true, force: true });
    } catch (error) {
      warnings.push(`${work} could not be removed: ${error.message}`);
    }
  }
}

/** Put a copy into an empty or new folder. A damaged copy is refused. Returns its number of files. */
export function restoreCopy(copy, folder, write = writeFileSync) {
  const checksums = readChecksums(copy);
  check(copy, checksums);
  mkdirSync(folder, { recursive: true });
  if (readdirSync(folder).length) throw new Error(`${folder} is not empty`);
  const names = Object.keys(checksums);
  try {
    copyFiles(copy, folder, names, write);
    check(folder, checksums);
  } catch (error) {
    throw new Error(`${error.message}. Files already restored are still in ${folder}`, {
      cause: error,
    });
  }
  return names.length;
}
