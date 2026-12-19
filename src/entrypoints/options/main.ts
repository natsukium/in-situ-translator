import { browser } from "wxt/browser";
import { localizeDocument, t } from "@/lib/i18n";
import {
  unwrap,
  type BackgroundRequest,
  type BenchmarkResult,
  type Broadcast,
  type LocalStatus,
  type Reply,
} from "@/lib/messages";
import { ServerEngine } from "@/lib/engines/server";
import type { ProfileSetting } from "@/lib/profiles";
import { getSettings, updateSettings, type EngineMode } from "@/lib/settings";

localizeDocument();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

async function ask<T>(req: BackgroundRequest): Promise<T> {
  return unwrap((await browser.runtime.sendMessage(req)) as Reply<T>);
}

const settings = await getSettings();

const serverUrl = $<HTMLInputElement>("server-url");
serverUrl.value = settings.serverUrl;
serverUrl.addEventListener("change", () => void updateSettings({ serverUrl: serverUrl.value.trim() }));

const model = $<HTMLSelectElement>("model");
if (settings.model) model.add(new Option(settings.model, settings.model));
model.value = settings.model;
model.addEventListener("change", () => void updateSettings({ model: model.value }));

const profile = $<HTMLSelectElement>("profile");
profile.value = settings.profile;
profile.addEventListener("change", () => void updateSettings({ profile: profile.value as ProfileSetting }));

const testResult = $("test-result");
$("test").addEventListener("click", async () => {
  testResult.textContent = t("connecting");
  try {
    const models = await new ServerEngine(serverUrl.value, "").listModels();
    const selected = model.value;
    model.length = 1;
    for (const id of models) model.add(new Option(id, id));
    model.value = models.includes(selected) ? selected : "";
    testResult.textContent = t("connected", models.join(", "));
  } catch (e) {
    testResult.textContent = t("failed", e instanceof Error ? e.message : String(e));
  }
});

const concurrency = $<HTMLInputElement>("concurrency");
concurrency.value = String(settings.concurrency);
concurrency.addEventListener("change", () => {
  const n = Math.min(64, Math.max(1, Math.round(Number(concurrency.value)) || 1));
  concurrency.value = String(n);
  void updateSettings({ concurrency: n });
});

const localConcurrency = $<HTMLInputElement>("local-concurrency");
localConcurrency.value = String(settings.localConcurrency ?? 1);
const setLocalConcurrency = (n: number) => {
  localConcurrency.value = String(n);
  void updateSettings({ localConcurrency: n });
  renderBenchmark();
};
localConcurrency.addEventListener("change", () => {
  setLocalConcurrency(Math.min(8, Math.max(1, Math.round(Number(localConcurrency.value)) || 1)));
});

for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="engine"]')) {
  radio.checked = radio.value === settings.engine;
  radio.addEventListener("change", () => void updateSettings({ engine: radio.value as EngineMode }));
}

const localStatus = $("local-status");
const download = $<HTMLButtonElement>("download");
const progress = $<HTMLProgressElement>("download-progress");
const benchmark = $<HTMLButtonElement>("benchmark");
const benchmarkStatus = $("benchmark-status");
const benchmarkTable = $<HTMLTableElement>("benchmark-results");
let benchmarkResults: BenchmarkResult[] = [];
let benchmarkRunning = false;
let modelCached = false;
/** Whether a progress broadcast arrived since this tab's last click; it outranks the click's own reply. */
let heardProgress = false;

function setBenchmarkRunning(running: boolean): void {
  benchmarkRunning = running;
  benchmark.disabled = running || !modelCached;
}

function renderBenchmark(): void {
  const body = benchmarkTable.tBodies[0]!;
  body.replaceChildren();
  benchmarkTable.hidden = benchmarkResults.length === 0;
  const best = Math.max(...benchmarkResults.map((r) => r.tokensPerSecond ?? 0));
  for (const r of benchmarkResults) {
    const row = body.insertRow();
    row.dataset.parallel = String(r.nParallel);
    row.classList.toggle("best", r.tokensPerSecond !== undefined && r.tokensPerSecond === best);
    row.insertCell().textContent = String(r.nParallel);
    row.insertCell().textContent =
      r.tokensPerSecond !== undefined ? r.tokensPerSecond.toFixed(1) : t("failed", r.error ?? "");
    const action = row.insertCell();
    if (r.tokensPerSecond === undefined) continue;
    if (localConcurrency.value === String(r.nParallel)) {
      action.textContent = t("inUse");
      action.className = "muted";
    } else {
      const use = document.createElement("button");
      use.textContent = t("useThis");
      use.disabled = benchmarkRunning;
      use.addEventListener("click", () => setLocalConcurrency(r.nParallel));
      action.append(use);
    }
  }
}

async function refreshLocal(): Promise<void> {
  try {
    const s = await ask<LocalStatus>({ type: "local-status" });
    if (!s.webgpu) {
      localStatus.textContent = t("webgpuUnavailable");
      download.disabled = true;
    } else {
      localStatus.textContent = s.cached ? t("modelReady") : t("modelNotDownloaded");
      download.disabled = s.cached;
      modelCached = s.cached;
      setBenchmarkRunning(benchmarkRunning);
    }
  } catch (e) {
    localStatus.textContent = t("unavailable", e instanceof Error ? e.message : String(e));
    download.disabled = true;
  }
}

browser.runtime.onMessage.addListener((msg: Broadcast) => {
  // Every options tab follows the measurement, whichever one started it.
  if (msg.type === "local-benchmark-progress") {
    const { running, results, done, error } = msg.progress;
    heardProgress = true;
    setBenchmarkRunning(!done);
    if (!done || results.length > 0) benchmarkResults = results;
    if (error !== undefined) benchmarkStatus.textContent = t("failed", error);
    else benchmarkStatus.textContent = done ? t("benchmarkNote") : t("benchmarkRunning", String(running));
    renderBenchmark();
    return;
  }
  if (msg.type !== "local-progress") return;
  const { loadedBytes, totalBytes } = msg.progress;
  if (loadedBytes !== undefined && totalBytes) {
    progress.hidden = false;
    progress.value = loadedBytes / totalBytes;
  }
});

download.addEventListener("click", async () => {
  download.disabled = true;
  progress.hidden = false;
  localStatus.textContent = t("downloading");
  try {
    await ask<void>({ type: "local-download" });
  } catch (e) {
    localStatus.textContent = t("downloadFailed", e instanceof Error ? e.message : String(e));
    download.disabled = false;
    return;
  }
  progress.hidden = true;
  await refreshLocal();
});

benchmark.addEventListener("click", async () => {
  heardProgress = false;
  setBenchmarkRunning(true);
  benchmarkResults = [];
  renderBenchmark();
  try {
    await ask<void>({ type: "local-benchmark" });
  } catch (e) {
    // Rejected because another tab's measurement is running: its broadcasts already set the state.
    if (heardProgress) return;
    setBenchmarkRunning(false);
    benchmarkStatus.textContent = t("failed", e instanceof Error ? e.message : String(e));
  }
});

$("clear-cache").addEventListener("click", async () => {
  await ask<void>({ type: "cache-clear" });
  $("cache-result").textContent = t("cleared");
});

void refreshLocal();
// Tests wait for this: until then a change would not be saved.
document.body.dataset.ready = "";
