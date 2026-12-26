import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { expiredCopies, makeCopy } from "../src/backup.js";

const cli = fileURLToPath(new URL("../src/backup-cli.js", import.meta.url));

const RESULTS = {
  "recordings/2026-10-23/a.csv": "timestamp,dba,band63,band125\n",
  "recordings/2026-10-24/b.csv": "synthetic readings\n",
  "reports/2026-10-23.html": "<p>synthetic report</p>\n",
};

const put = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
};

/** Every file under a folder, as { name: text }. */
const contents = (root) =>
  Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((path) => [path.slice(root.length + 1), readFileSync(path, "utf8")]),
  );

/** A project folder with results, and an empty second folder that its config names. */
function inTemp(callback) {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-backup-"));
  const project = join(directory, "project");
  const second = join(directory, "second");
  try {
    put(project, RESULTS);
    put(project, { "config.json": JSON.stringify({ backupFolder: second }) });
    mkdirSync(second);
    const run = (...args) =>
      spawnSync(process.execPath, [cli, ...args], { cwd: project, encoding: "utf8" });
    return callback({ directory, project, second, run });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("a dated copy can be restored into an empty folder, and the originals are unchanged", () => {
  inTemp(({ directory, project, second, run }) => {
    const before = contents(project);
    const made = run();
    assert.equal(made.status, 0, made.stderr);
    const [name, ...others] = readdirSync(second);
    assert.deepEqual(others, []);
    assert.match(name, /^noise-monitor-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ$/);
    assert.equal(made.stdout, `Copied 3 files to ${join(second, name)}\n`);

    const restored = join(directory, "restored");
    const result = run("restore", join(second, name), restored);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(contents(restored), RESULTS);
    assert.deepEqual(contents(project), before);
  });
});

test("copying is off until the config names a folder", () => {
  inTemp(({ project, second, run }) => {
    for (const config of [undefined, "{}"]) {
      rmSync(join(project, "config.json"), { force: true });
      if (config) put(project, { "config.json": config });
      const result = run();
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /^Nothing was copied: config\.json does not set backupFolder/);
    }
    assert.deepEqual(readdirSync(second), []);
    put(project, { "config.json": "{" });
    const broken = run();
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /^Backup failed: .*JSON/);
  });
});

test("only measurements and reports are copied, never sound", () => {
  inTemp(({ project, second, run }) => {
    put(project, {
      "recordings/2026-10-23/a.wav": "sound",
      "recordings/recorder.log": "log",
      "recordings/2026-10-23/._a.csv": "macOS copy",
      "other/c.csv": "not a result",
    });
    assert.equal(run().status, 0);
    const copy = contents(join(second, readdirSync(second)[0]));
    assert.deepEqual(Object.keys(copy).sort(), ["checksums.json", ...Object.keys(RESULTS)]);
  });
});

test("the newest copy is kept for each of the latest seven days and four weeks", () => {
  const copy = (date, time = "06-00-00") => `noise-monitor-${date}T${time}Z`;
  // 1 March 2026 is a Sunday, so weeks end on the 1st, 8th, 15th, 22nd and 29th.
  const daily = Array.from({ length: 31 }, (_, n) =>
    copy(`2026-03-${String(n + 1).padStart(2, "0")}`),
  );
  const earlier = copy("2026-03-31", "05-00-00");
  const expired = expiredCopies([earlier, ...daily].reverse());
  assert.deepEqual(
    daily.filter((name) => !expired.includes(name)).map((name) => name.slice(22, 24)),
    ["15", "22", "25", "26", "27", "28", "29", "30", "31"],
  );
  assert.ok(expired.includes(earlier));
  // Copies that stop for a while do not run out: only newer ones replace them.
  assert.deepEqual(expiredCopies(daily.slice(0, 7)), []);
});

test("a new copy removes expired and unfinished ones, and nothing else", () => {
  inTemp(({ second, run }) => {
    const copy = (day) => `noise-monitor-2020-01-${day}T06-00-00Z`;
    const days = ["01", "02", "03", "04", "05", "06", "07", "08", "09"];
    for (const day of days) put(second, { [`${copy(day)}/checksums.json`]: "{}" });
    // Cut off before its checksums were written, so it must not count as the copy for its day.
    const unfinished = "noise-monitor-2020-01-09T07-00-00Z";
    put(second, { [`${unfinished}/recordings/a.csv`]: "", "2020-01-01/mine.csv": "" });
    assert.equal(run().status, 0);
    const left = readdirSync(second).sort();
    assert.deepEqual(left.slice(0, -1), [
      "2020-01-01",
      ...["04", "05", "06", "07", "08", "09"].map(copy),
    ]);
    assert.equal(left.length, 8);
  });
});

test("a missing second folder fails with a clear message and is not created", () => {
  inTemp(({ project, second, run }) => {
    rmSync(second, { recursive: true });
    const before = contents(project);
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Backup failed: .*second is not there\. Is its disk connected\?/);
    assert.ok(!existsSync(second));
    assert.deepEqual(contents(project), before);
  });
});

test("a full second folder fails, and leaves the originals and earlier copies as they were", () => {
  inTemp(({ project, second }) => {
    put(second, { "noise-monitor-2020-01-01T06-00-00Z/checksums.json": "{}" });
    const [before, earlier] = [contents(project), contents(second)];
    let written = 0;
    const write = (path, data, options) => {
      written += 1;
      if (written === 2) throw new Error("ENOSPC: no space left on device, write");
      writeFileSync(path, data, options);
    };
    assert.throws(() => makeCopy(project, second, write), /ENOSPC: no space left/);
    assert.deepEqual(contents(second), earlier);
    assert.equal(readdirSync(second).length, 1);
    assert.deepEqual(contents(project), before);
  });
});

test("a copy that does not match what was read is not kept", () => {
  inTemp(({ project, second }) => {
    const write = (path, data, options) =>
      writeFileSync(path, path.endsWith("a.csv") ? data.subarray(1) : data, options);
    assert.throws(
      () => makeCopy(project, second, write),
      /damaged or missing in the copy: .*a\.csv/,
    );
    assert.deepEqual(readdirSync(second), []);
  });
});

test("a recording that grows while it is copied does not fail the copy", () => {
  inTemp(({ project, second }) => {
    const write = (path, data, options) => {
      writeFileSync(path, data, options);
      writeFileSync(join(project, "recordings/2026-10-23/a.csv"), "new row\n", { flag: "a" });
    };
    const { copy } = makeCopy(project, second, write);
    const name = "recordings/2026-10-23/a.csv";
    assert.equal(contents(copy)[name], RESULTS[name]);
  });
});

test("a damaged copy is not restored, and the damaged files are named", () => {
  inTemp(({ directory, second, run }) => {
    run();
    const copy = join(second, readdirSync(second)[0]);
    const restored = join(directory, "restored");
    put(copy, { "recordings/2026-10-23/a.csv": "changed" });
    rmSync(join(copy, "reports/2026-10-23.html"));
    const damaged = run("restore", copy, restored);
    assert.equal(damaged.status, 1);
    assert.match(
      damaged.stderr,
      /^Restore failed: damaged or missing in the copy: recordings\/2026-10-23\/a\.csv, reports\/2026-10-23\.html\n$/,
    );
    rmSync(join(copy, "checksums.json"));
    const unfinished = run("restore", copy, restored);
    assert.equal(unfinished.status, 1);
    assert.match(unfinished.stderr, /^Restore failed: .*checksums\.json/);
    assert.ok(!existsSync(restored));
  });
});

test("restoring refuses a folder that is not empty", () => {
  inTemp(({ project, second, run }) => {
    run();
    const before = contents(project);
    const result = run("restore", join(second, readdirSync(second)[0]), project);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Restore failed: .*project is not empty/);
    assert.deepEqual(contents(project), before);
  });
});

test("without any readings no copy is made, so a deleted folder cannot push out good copies", () => {
  inTemp(({ project, second, run }) => {
    rmSync(join(project, "recordings"), { recursive: true });
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Backup failed: there are no readings in recordings/);
    assert.deepEqual(readdirSync(second), []);
  });
});

test("a second folder inside the project folder is refused", () => {
  inTemp(({ project, run }) => {
    put(project, { "config.json": '{ "backupFolder": "recordings" }' });
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Backup failed: .*recordings is inside the project folder/);
  });
});

test("any other arguments are a usage error", () => {
  inTemp(({ second, run }) => {
    for (const args of [["copy"], ["restore"], ["restore", "a"], ["restore", "a", "b", "c"]]) {
      const result = run(...args);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /^Usage: /);
    }
    assert.deepEqual(readdirSync(second), []);
  });
});
