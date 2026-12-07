import { browser } from "wxt/browser";
import { LANGUAGES } from "@/lib/languages";
import type { ContentCommand, ContentState } from "@/lib/messages";
import { getSettings, setAlwaysTranslate, updateSettings } from "@/lib/settings";
import { sendToTab } from "@/lib/tabs";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const toggle = $<HTMLButtonElement>("toggle");
const status = $<HTMLParagraphElement>("status");
const retry = $<HTMLButtonElement>("retry");

const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
const hostname = tab?.url ? new URL(tab.url).hostname : "";

async function send(cmd: ContentCommand): Promise<ContentState | undefined> {
  if (tab?.id === undefined) return undefined;
  try {
    return await sendToTab(tab.id, cmd);
  } catch {
    status.textContent = "This page cannot be translated.";
    for (const b of document.querySelectorAll("button")) b.disabled = true;
    return undefined;
  }
}

function render(state: ContentState | undefined): void {
  if (!state) return;
  toggle.textContent = state.active ? "Show original" : "Translate page";
  retry.hidden = state.lastError === undefined;
  status.textContent = state.lastError === undefined ? "" : `Some paragraphs could not be translated: ${state.lastError}`;
}

toggle.addEventListener("click", async () => {
  const state = await send({ type: "get-state" });
  render(await send({ type: state?.active ? "restore" : "translate-page" }));
});
$("selection").addEventListener("click", async () => {
  render(await send({ type: "translate-selection" }));
});
retry.addEventListener("click", async () => {
  render(await send({ type: "retry" }));
});
$("pick").addEventListener("click", async () => {
  await send({ type: "pick-element" });
  window.close();
});
$("options").addEventListener("click", (e) => {
  e.preventDefault();
  void browser.runtime.openOptionsPage();
  window.close();
});

const settings = await getSettings();
const source = $<HTMLSelectElement>("source");
const target = $<HTMLSelectElement>("target");
source.add(new Option("Auto-detect", "auto"));
for (const [code, name] of Object.entries(LANGUAGES)) {
  source.add(new Option(name, code));
  target.add(new Option(name, code));
}
source.value = settings.sourceLang;
target.value = settings.targetLang;
source.addEventListener("change", () => void updateSettings({ sourceLang: source.value }));
target.addEventListener("change", () => void updateSettings({ targetLang: target.value }));

const always = $<HTMLInputElement>("always");
$("always-label").textContent = hostname ? `Always translate ${hostname}` : "Always translate this site";
always.disabled = !hostname;
always.checked = settings.alwaysTranslate.includes(hostname);
always.addEventListener("change", async () => {
  await setAlwaysTranslate(hostname, always.checked);
  if (always.checked) render(await send({ type: "translate-page" }));
});

const refresh = async () => {
  const state = await send({ type: "get-state" });
  render(state);
  return state;
};
// Failures arrive while the popup is open, so it keeps asking until the page stops answering.
if (await refresh()) {
  const timer = setInterval(async () => {
    if (!(await refresh())) clearInterval(timer);
  }, 1000);
}
