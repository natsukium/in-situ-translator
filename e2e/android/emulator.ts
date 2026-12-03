/**
 * Makes sure a device runs the Firefox for Android that `nix develop .#android` provides:
 * boots a headless emulator from an AVD under .cache/android unless one is already attached,
 * then installs Fenix if it is missing or another version. Run by `pnpm test:e2e:android`;
 * outside that shell it does nothing and the tests skip themselves.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const AVD_NAME = "in-situ-translator";
const CACHE = path.resolve(import.meta.dirname, "../../.cache/android");
const { ANDROID_HOME, ANDROID_SYSTEM_IMAGE, FENIX_APK, FENIX_VERSION } = process.env;

const run = (cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env) =>
  execFileSync(cmd, args, { encoding: "utf8", env }).trim();
const adb = (...args: string[]) => run("adb", args);
const devices = () =>
  adb("devices")
    .split("\n")
    .slice(1)
    .filter((line) => line.endsWith("\tdevice"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

if (!ANDROID_HOME || !FENIX_APK || !ANDROID_SYSTEM_IMAGE) {
  console.log("emulator: not in `nix develop .#android`; the android tests will be skipped");
  process.exit(0);
}

if (devices().length === 0) {
  const env = { ...process.env, ANDROID_AVD_HOME: path.join(CACHE, "avd") };
  fs.mkdirSync(env.ANDROID_AVD_HOME, { recursive: true });
  if (!fs.existsSync(path.join(env.ANDROID_AVD_HOME, `${AVD_NAME}.ini`))) {
    console.log(`emulator: creating AVD ${AVD_NAME} (${ANDROID_SYSTEM_IMAGE})`);
    execFileSync("avdmanager", ["create", "avd", "--force", "-n", AVD_NAME, "-k", ANDROID_SYSTEM_IMAGE, "-d", "pixel_6"], {
      env,
      input: "no\n",
      stdio: ["pipe", "ignore", "inherit"],
    });
  }
  console.log(`emulator: booting ${AVD_NAME}; log in .cache/android/emulator.log`);
  const log = fs.openSync(path.join(CACHE, "emulator.log"), "w");
  spawn(
    "emulator",
    ["-avd", AVD_NAME, "-no-window", "-no-audio", "-no-snapshot", "-no-boot-anim", "-no-metrics", "-gpu", "swiftshader_indirect"],
    { env, detached: true, stdio: ["ignore", log, log] },
  ).unref();
  adb("wait-for-device");
  const deadline = Date.now() + 5 * 60_000;
  while (adb("shell", "getprop", "sys.boot_completed") !== "1") {
    if (Date.now() > deadline) throw new Error("emulator did not finish booting; see .cache/android/emulator.log");
    await sleep(1000);
  }
  for (const scale of ["window_animation_scale", "transition_animation_scale", "animator_duration_scale"]) {
    adb("shell", "settings", "put", "global", scale, "0");
  }
  console.log("emulator: booted; stop it with `adb emu kill`");
}

const installed = /versionName=(\S+)/.exec(adb("shell", "dumpsys", "package", "org.mozilla.firefox"))?.[1];
if (installed !== FENIX_VERSION) {
  console.log(`emulator: installing Firefox for Android ${FENIX_VERSION}${installed ? ` over ${installed}` : ""}`);
  adb("install", "-r", "-d", FENIX_APK);
}
