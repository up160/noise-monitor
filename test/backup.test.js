import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { expiredCopies, makeCopy, restoreCopy } from "../src/backup.js";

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

test("nothing is copied until the config names a folder, and the command says so and fails", () => {
  inTemp(({ project, second, run }) => {
    for (const config of [undefined, "{}", "null"]) {
      rmSync(join(project, "config.json"), { force: true });
      if (config) put(project, { "config.json": config });
      const result = run();
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /^Backup failed: nothing was copied: \/.*project\/config\.json does not set backupFolder\n$/,
      );
    }
    assert.deepEqual(readdirSync(second), []);
    put(project, { "config.json": "{" });
    const broken = run();
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /^Backup failed: .*JSON/);
  });
});

test("only measurements and reports are copied, never sound, and links are named", () => {
  inTemp(({ directory, project, second, run }) => {
    put(directory, { "elsewhere/d.csv": "not in the project" });
    symlinkSync(join(directory, "elsewhere"), join(project, "recordings/linked"));
    put(project, {
      "recordings/2026-10-23/a.wav": "sound",
      "recordings/recorder.log": "log",
      "recordings/2026-10-23/._a.csv": "macOS copy",
      "other/c.csv": "not a result",
    });
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "Warning: recordings/linked is a link, so it was not copied\n");
    const copy = contents(join(second, readdirSync(second)[0]));
    assert.deepEqual(Object.keys(copy).sort(), ["checksums.json", ...Object.keys(RESULTS)]);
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

test("a copy gets its dated name last, and a recording may grow while it is copied", () => {
  inTemp(({ project, second }) => {
    const name = "recordings/2026-10-23/a.csv";
    const write = (path, data, options) => {
      assert.deepEqual(readdirSync(second), ["noise-monitor-unfinished"]);
      writeFileSync(path, data, options);
      writeFileSync(join(project, name), "new row\n", { flag: "a" });
    };
    const { copy } = makeCopy(project, second, write);
    assert.deepEqual(readdirSync(second), [basename(copy)]);
    assert.equal(contents(copy)[name], RESULTS[name]);
  });
});

const copyDated = (date, hour = "06") => `noise-monitor-${date}T${hour}-00-00Z`;

test("a day's last copy is kept for a week, and a week's last copy for three weeks", () => {
  const dateOf = (day) => new Date(Date.UTC(2026, 2, 2 + day)).toISOString().slice(0, 10);
  // How many days each of the first week's copies lasts, Monday's first, with two copies a day.
  const lasted = { "05": [], "06": [] };
  let kept = [];
  for (let today = 0; today < 40; today += 1) {
    kept.push(copyDated(dateOf(today), "05"), copyDated(dateOf(today), "06"));
    const expired = expiredCopies(kept);
    kept = kept.filter((name) => !expired.includes(name));
    for (let day = 0; day < 7; day += 1) {
      for (const hour of ["05", "06"]) {
        if (expired.includes(copyDated(dateOf(day), hour))) lasted[hour][day] = today - day;
      }
    }
  }
  assert.deepEqual(lasted, { "05": [0, 0, 0, 0, 0, 0, 0], "06": [7, 7, 7, 7, 7, 7, 22] });
});

const januaryCopies = (year, count) =>
  Array.from({ length: count }, (_, n) => copyDated(`${year}-01-0${n + 1}`));

test("a new copy removes expired ones, and nothing else", () => {
  inTemp(({ second, run }) => {
    const older = januaryCopies(2020, 9);
    // Not names this tool could have written.
    const others = ["2020-01-01", copyDated("2020-99-99"), `${older[0]} copy`];
    for (const name of [...older, ...others]) mkdirSync(join(second, name));
    const result = run();
    assert.equal(result.stderr, "");
    const made = basename(result.stdout.trim());
    assert.deepEqual(readdirSync(second).sort(), [...others, ...older.slice(3), made].sort());
  });
});

test("copies dated in the future are left alone, and never push out the new copy", () => {
  inTemp(({ second, run }) => {
    const later = januaryCopies(2999, 8);
    for (const name of later) mkdirSync(join(second, name));
    const result = run();
    assert.equal(result.status, 0);
    assert.match(
      result.stderr,
      /^Warning: 8 copies are dated later than this one, .*clock.* delete them by hand/,
    );
    assert.deepEqual(readdirSync(second).sort(), [basename(result.stdout.trim()), ...later]);
  });
});

/** Replace one function of node:fs, for backup.js too, while the callback runs. */
function withMock(t, name, replacement, callback) {
  const mock = t.mock.method(fs, name, replacement);
  syncBuiltinESMExports();
  try {
    return callback();
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
}

test("an old copy that cannot be removed is a warning, and later backups try it again", (t) => {
  inTemp(({ project, second }) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 9, 24, 8) });
    const [oldest, ...older] = januaryCopies(2020, 7);
    for (const name of [oldest, ...older]) put(second, { [`${name}/recordings/a.csv`]: "" });
    // As if a file in the oldest copy were locked.
    const remove = fs.rmSync;
    const locked = (path, options) => {
      if (path.includes(oldest)) throw new Error("EPERM");
      remove(path, options);
    };
    const made = [];
    const backUp = () => {
      const { copy, warnings } = makeCopy(project, second);
      made.push(basename(copy));
      t.mock.timers.tick(1000);
      return warnings;
    };
    withMock(t, "rmSync", locked, () => {
      assert.deepEqual(backUp(), [`${oldest} could not be removed: EPERM`]);
      // Renamed before it is deleted, so what is left of it never counts as a copy.
      assert.deepEqual(readdirSync(second).sort(), [`${oldest}-expired`, ...older, ...made]);
      assert.deepEqual(backUp(), [`${oldest}-expired could not be removed: EPERM`]);
    });
    assert.deepEqual(backUp(), []);
    assert.deepEqual(readdirSync(second).sort(), [...older, made.at(-1)]);
  });
});

test("only folders with exactly the names this tool gives are ever deleted", () => {
  inTemp(({ directory, second, run }) => {
    const [first, ...older] = januaryCopies(2020, 9);
    const leftover = `${first}-expired`;
    put(second, { [`${leftover}/recordings/a.csv`]: "" });
    // The last one fills the fourth week kept, so any older copy is removed.
    for (const name of [...older, copyDated("2019-12-20")]) mkdirSync(join(second, name));
    const impossible = [
      copyDated("2019-99-99"),
      copyDated("2019-02-30"),
      copyDated("2019-03-05", "24"),
      "noise-monitor-2019-03-06T99-99-99Z",
    ];
    const mine = [
      ...impossible,
      ...impossible.map((name) => `${name}-expired`),
      "something-expired",
      "noise-monitor-expired",
      "noise-monitor-2020-01-01-expired",
      `my ${leftover}`,
      `${leftover} copy`,
      `${leftover}-expired`,
      // With dates of their own, as a Mac's file system ignores letter case.
      copyDated("2018-01-01").toUpperCase(),
      `${copyDated("2018-01-02")}-expired`.toUpperCase(),
      `photos/${leftover}`,
      `photos/${first}`,
    ];
    for (const name of mine) put(second, { [`${name}/mine.txt`]: "mine" });
    // Exact names, but of a file or a link, which this tool never makes.
    put(second, {
      [copyDated("2019-01-01")]: "mine",
      [`${copyDated("2019-01-01")}-expired`]: "mine",
    });
    put(directory, { "elsewhere/mine.txt": "mine" });
    const links = [copyDated("2019-01-02"), `${copyDated("2019-01-02")}-expired`];
    for (const name of links) symlinkSync(join(directory, "elsewhere"), join(second, name));

    const before = contents(directory);
    const result = run();
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.ok(!existsSync(join(second, leftover)));
    assert.ok(!existsSync(join(second, older[0])));
    for (const name of links) assert.ok(lstatSync(join(second, name)).isSymbolicLink());
    const after = contents(directory);
    for (const [name, text] of Object.entries(before)) {
      if (!name.startsWith(join("second", leftover, "recordings"))) assert.equal(after[name], text);
    }
  });
});

test("a copy dated 1 January 1970 is removed like any other", () => {
  inTemp(({ second, run }) => {
    const [early, late] = [copyDated("1970-01-01", "05"), copyDated("1970-01-01", "06")];
    for (const name of [early, late]) mkdirSync(join(second, name));
    const result = run();
    assert.equal(result.stderr, "");
    assert.deepEqual(readdirSync(second).sort(), [late, basename(result.stdout.trim())]);
  });
});

/** Put a link where the project has a file or folder, or nothing yet. */
const replaceWithLink = (path, target) => {
  rmSync(path, { recursive: true, force: true });
  symlinkSync(target, path);
};

test("a copy, or what is left of one, is never removed while originals are really in it", () => {
  const cases = {
    "recordings links to the copy": ({ project }, copy) =>
      replaceWithLink(join(project, "recordings"), copy),
    "recordings links to a folder inside it": ({ project }, copy) =>
      replaceWithLink(join(project, "recordings"), join(copy, "recordings")),
    "recordings links to a link into it": ({ directory, project }, copy) => {
      symlinkSync(join(copy, "recordings"), join(directory, "hop"));
      replaceWithLink(join(project, "recordings"), join(directory, "hop"));
    },
    "reports links into it": ({ project }, copy) =>
      replaceWithLink(join(project, "reports"), join(copy, "reports")),
    "one night links into it": ({ project }, copy) =>
      replaceWithLink(join(project, "recordings/night"), join(copy, "recordings/2026-10-23")),
    "one file links into it": ({ project }, copy) =>
      replaceWithLink(
        join(project, "recordings/2026-10-24/b.csv"),
        join(copy, "recordings/2026-10-24/b.csv"),
      ),
    "the project is in it": ({ project }, copy) => {
      renameSync(project, join(copy, "project"));
      symlinkSync(join(copy, "project"), project);
    },
  };
  for (const [label, link] of Object.entries(cases)) {
    for (const name of [copyDated("2019-01-01"), `${copyDated("2019-01-01")}-expired`]) {
      inTemp((folders) => {
        // With the new copy, these fill the seven days and four weeks kept.
        const older = [copyDated("2019-12-20"), ...januaryCopies(2020, 9)];
        for (const each of older) mkdirSync(join(folders.second, each));
        const copy = join(folders.second, name);
        put(copy, RESULTS);
        link(folders, copy);
        const before = contents(copy);
        const result = folders.run();
        assert.equal(result.status, 0, `${label}: ${result.stderr}`);
        assert.ok(existsSync(copy), `${label}: ${name} was removed`);
        assert.deepEqual(contents(copy), before, label);
        const kept = result.stderr.split("\n").filter((line) => line.includes("not be removed"));
        assert.equal(kept.length, 1, label);
        assert.match(
          kept[0],
          new RegExp(
            `^Warning: ${name} could not be removed: re(cording|port)s\\S* is in it, or links into it, ` +
              "so originals would be deleted\\. Copy them out and use that copy instead$",
          ),
        );
        // Others still expire.
        assert.ok(!existsSync(join(folders.second, older[1])), label);
      });
    }
  }
});

test("no copy is removed while it is not known where a link leads", () => {
  for (const name of ["recordings/night", "reports"]) {
    inTemp(({ directory, project, second, run }) => {
      const older = januaryCopies(2020, 8);
      for (const each of older) mkdirSync(join(second, each));
      replaceWithLink(join(project, name), join(directory, "gone"));
      const result = run();
      assert.equal(result.status, 0);
      assert.ok(
        result.stderr.endsWith(
          `Warning: ${older[0]} could not be removed: ${name} is a link that cannot be followed, ` +
            "so it may lead there. Mend or delete the link\n",
        ),
        result.stderr,
      );
      assert.deepEqual(readdirSync(second).slice(0, 8), older);
    });
  }
});

test("an old working folder is not cleared while originals are really in it", () => {
  inTemp(({ project, second, run }) => {
    const work = join(second, "noise-monitor-unfinished");
    put(work, RESULTS);
    utimesSync(work, 0, 0);
    replaceWithLink(join(project, "recordings"), join(work, "recordings"));
    const result = run();
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /^Backup failed: noise-monitor-unfinished could not be removed: recordings is in it, or links/,
    );
    assert.deepEqual(contents(work), RESULTS);
  });
});

test("two runs in the same second are refused with a plain message, and the first copy stays", (t) => {
  inTemp(({ project, second }) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 9, 24, 8) });
    makeCopy(project, second);
    const before = contents(second);
    assert.throws(() => makeCopy(project, second), {
      message: "noise-monitor-2026-10-24T08-00-00Z was made in this same second. Run it again",
    });
    assert.deepEqual(contents(second), before);
    assert.equal(readdirSync(second).length, 1);
  });
});

test("two runs that start at the same moment are refused with a plain message", (t) => {
  inTemp(({ project, second }) => {
    const work = join(second, "noise-monitor-unfinished");
    // As if the other run made its working folder just before this one does.
    const make = fs.mkdirSync;
    const beaten = (path, options) => {
      if (path === work) make(path);
      return make(path, options);
    };
    withMock(t, "mkdirSync", beaten, () =>
      assert.throws(() => makeCopy(project, second), /^Error: another backup is running/),
    );
    assert.deepEqual(readdirSync(second), [basename(work)]);
  });
});

test("a run beaten to clearing an old working folder is refused with a plain message", (t) => {
  inTemp(({ project, second }) => {
    const work = join(second, "noise-monitor-unfinished");
    mkdirSync(work);
    utimesSync(work, 0, 0);
    // As if the other run cleared it and began its copy while this one was clearing it.
    const beaten = () => {
      put(work, { "copy/recordings/a.csv": "" });
      throw Object.assign(new Error("ENOTEMPTY: directory not empty"), { code: "ENOTEMPTY" });
    };
    withMock(t, "rmSync", beaten, () =>
      assert.throws(() => makeCopy(project, second), /^Error: another backup is running/),
    );
    assert.deepEqual(Object.keys(contents(second)), [
      "noise-monitor-unfinished/copy/recordings/a.csv",
    ]);
  });
});

test("two runs cannot overlap, and one that was cut off stops blocking after six hours", () => {
  inTemp(({ second, run }) => {
    put(second, { "noise-monitor-unfinished/copy/recordings/a.csv": "" });
    const before = contents(second);
    const blocked = run();
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /^Backup failed: another backup is running/);
    assert.deepEqual(contents(second), before);

    const sevenHoursAgo = Date.now() / 1000 - 7 * 3600;
    utimesSync(join(second, "noise-monitor-unfinished"), sevenHoursAgo, sevenHoursAgo);
    assert.equal(run().status, 0);
    assert.match(readdirSync(second).join(), /^noise-monitor-[\dTZ-]+$/);
  });
});

test("a backup that cannot be made safely is refused, with the reason", () => {
  const config = (backupFolder) => ({ "config.json": JSON.stringify({ backupFolder }) });
  const cases = [
    [
      /second is not there\. Is its disk connected\?/,
      ({ second }) => rmSync(second, { recursive: true }),
    ],
    [/reports must be outside the project/, ({ project }) => put(project, config("reports"))],
    [
      /second must be outside the project/,
      ({ project, second }) => {
        rmSync(join(project, "recordings"), { recursive: true });
        put(second, { "2026-10-23/a.csv": "" });
        symlinkSync(second, join(project, "recordings"));
      },
    ],
    // Copies of nothing would in time replace the good ones.
    [
      /no readings in recordings/,
      ({ project }) => rmSync(join(project, "recordings"), { recursive: true }),
    ],
  ];
  for (const [reason, change] of cases) {
    inTemp((folders) => {
      change(folders);
      const before = contents(folders.directory);
      const result = folders.run();
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^Backup failed: /);
      assert.match(result.stderr, reason);
      assert.deepEqual(contents(folders.directory), before);
    });
  }
});

test("a copy or a list that was not written correctly is not kept", () => {
  inTemp(({ project, second }) => {
    const change = (name, edit) => (path, data, options) =>
      writeFileSync(path, path.endsWith(name) ? edit(String(data)) : data, options);
    for (const write of [
      change("a.csv", (text) => text.slice(1)),
      change("checksums.json", (text) => text.replace(/.*a\.csv.*\n/, "")),
    ]) {
      assert.throws(
        () => makeCopy(project, second, write),
        /damaged, missing or not listed: .*a\.csv$/,
      );
      assert.deepEqual(readdirSync(second), []);
    }
  });
});

test("copies and restored files are as private as the originals", () => {
  inTemp(({ directory, project, second }) => {
    chmodSync(join(project, "recordings/2026-10-23/a.csv"), 0o600);
    const { copy } = makeCopy(project, second);
    restoreCopy(copy, join(directory, "restored"));
    const mode = (path) => statSync(path).mode & 0o777;
    assert.equal(mode(copy), 0o700);
    assert.equal(mode(join(directory, "restored/recordings/2026-10-23/a.csv")), 0o600);
  });
});

test("a copy is not restored unless its files and its list match exactly", () => {
  const list = (copy, edit) => {
    const path = join(copy, "checksums.json");
    writeFileSync(path, JSON.stringify(edit(JSON.parse(readFileSync(path, "utf8")))));
  };
  const cases = [
    [/2026-10-23\/a\.csv$/m, (copy) => put(copy, { "recordings/2026-10-23/a.csv": "changed" })],
    [/reports\/2026-10-23\.html$/m, (copy) => rmSync(join(copy, "reports/2026-10-23.html"))],
    [
      /2026-10-24\/b\.csv$/m,
      (copy) => list(copy, (all) => ({ ...all, "recordings/2026-10-24/b.csv": undefined })),
    ],
    [/a\.csv, .*b\.csv, .*html$/m, (copy) => list(copy, () => ({}))],
    [/\.\.\/outside\.csv$/m, (copy) => list(copy, (all) => ({ ...all, "../outside.csv": "0" }))],
    [
      /no readings/,
      (copy) =>
        ["recordings", "reports"].map((name) => rmSync(join(copy, name), { recursive: true })),
    ],
    [/checksums\.json/, (copy) => rmSync(join(copy, "checksums.json"))],
  ];
  for (const [reason, damage] of cases) {
    inTemp(({ directory, project, second, run }) => {
      const { copy } = makeCopy(project, second);
      damage(copy);
      const result = run("restore", copy, join(directory, "restored"));
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^Restore failed: /);
      assert.match(result.stderr, reason);
      assert.ok(!existsSync(join(directory, "restored")));
    });
  }
});

test("restoring refuses a folder that is not empty", () => {
  inTemp(({ project, second, run }) => {
    const { copy } = makeCopy(project, second);
    const before = contents(project);
    const result = run("restore", copy, project);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Restore failed: .*project is not empty/);
    assert.deepEqual(contents(project), before);
  });
});

test("a restore that goes wrong says so, and deletes nothing", () => {
  inTemp(({ directory, project, second }) => {
    const { copy } = makeCopy(project, second);
    const restored = join(directory, "restored");
    const write = (path, data, options) => {
      put(restored, { "mine.txt": "mine" });
      writeFileSync(path, path.endsWith("a.csv") ? "wrong" : data, options);
    };
    assert.throws(
      () => restoreCopy(copy, restored, write),
      /a\.csv\. Files already restored are still in .*restored$/,
    );
    assert.equal(contents(restored)["mine.txt"], "mine");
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
