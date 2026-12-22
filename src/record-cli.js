import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createArrivalClock } from "./arrival-clock.js";
import { createRecorder, localTime } from "./recorder.js";

const USAGE = "Usage: <audio> | node src/record-cli.js <recordings folder> --rate HZ --from HH:MM --to HH:MM";
const OPTIONS = ["--rate", "--from", "--to"];

/** { folder, rate, from, to }, or { error }. */
function parseArguments(argv) {
  const rest = [];
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const name = OPTIONS.find((option) => arg === option || arg.startsWith(`${option}=`));
    if (name) values[name] = arg === name ? argv[++index] : arg.slice(name.length + 1);
    else rest.push(arg);
  }
  if (OPTIONS.some((option) => values[option] === undefined) || rest.length !== 1 || rest[0].startsWith("-")) return { error: USAGE };
  const rate = /^\d+$/.test(values["--rate"] ?? "") ? Number(values["--rate"]) : undefined;
  return { folder: rest[0], rate, from: values["--from"], to: values["--to"] };
}

/** Raw bytes to 32-bit float samples, holding back a sample split between two pieces. */
function createDecoder() {
  let left = Buffer.alloc(0);
  return (bytes) => {
    const all = left.length ? Buffer.concat([left, bytes]) : bytes;
    const samples = new Float32Array(Math.floor(all.length / 4));
    for (let n = 0; n < samples.length; n += 1) samples[n] = all.readFloatLE(n * 4);
    left = all.subarray(samples.length * 4);
    return samples;
  };
}

function record({ folder, ...options }) {
  const show = (line) => process.stderr.write(`${line}\n`);
  /** Show a problem and keep it in the recorder's log, as the recorder does for its own. */
  const report = (text) => {
    const line = `${localTime(Math.floor(Date.now() / 1000))} ${text}`;
    show(line);
    try {
      appendFileSync(join(folder, "recorder.log"), `${line}\n`);
    } catch (error) {
      process.stderr.write(`recorder.log could not be written: ${error.message}\n`);
    }
  };
  // Losing the terminal must not end the recording by itself.
  process.stderr.on("error", () => {});
  const recorder = createRecorder({ folder, report: show, ...options });
  const clock = createArrivalClock({ rate: options.rate, deliver: recorder.add, report });
  const decode = createDecoder();
  let ended = false;
  const stop = (code, reason) => {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    if (reason) report(reason);
    try {
      recorder.end();
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      code = 1;
    }
    process.exitCode = code;
    process.stdin.destroy();
  };
  /** Do a step of work; a failure such as a full disk ends the recording with its reason. */
  const attempt = (step) => {
    if (ended) return;
    try {
      step();
    } catch (error) {
      stop(1, `Recording stopped: ${error.message}`);
    }
  };
  const timer = setInterval(() => attempt(() => recorder.tick(Date.now())), 5000);
  process.stdin.on("data", (bytes) => attempt(() => clock.add(decode(bytes), Date.now())));
  process.stdin.on("end", () => stop(1, "Recording stopped: the audio ended."));
  process.stdin.on("error", (error) => stop(1, `Recording stopped: ${error.message}`));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop(0));
}

const options = parseArguments(process.argv.slice(2));
if (options.error || process.stdin.isTTY) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  try {
    record(options);
  } catch (error) {
    console.error(error.message);
    process.exitCode = error instanceof RangeError ? 2 : 1;
  }
}
