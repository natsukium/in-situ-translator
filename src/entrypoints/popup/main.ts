import { browser } from "wxt/browser";
import { engineNote } from "@/lib/engine-note";
import { languageName, localizeDocument, t } from "@/lib/i18n";
import { LANGUAGES } from "@/lib/languages";
import type { ContentCommand, ContentState } from "@/lib/messages";
import { getSettings, setAlwaysTranslate, updateSettings } from "@/lib/settings";
import { sendToTab } from "@/lib/tabs";

localizeDocument();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const toggle = $<HTMLButtonElement>("toggle");
const status = $<HTMLParagraphElement>("status");
const retry = $<HTMLButtonElement>("retry");
const engine = $<HTMLParagraphElement>("engine");

const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
const hostname = tab?.url ? new URL(tab.url).hostname : "";

const settings = await getSettings();

async function send(cmd: ContentCommand): Promise<ContentState | undefined> {
  if (tab?.id === undefined) return undefined;
  try {
    return await sendToTab(tab.id, cmd);
  } catch {
    status.textContent = t("pageCannotBeTranslated");
    for (const b of document.querySelectorAll("button")) b.disabled = true;
    return undefined;
  }
}

function render(state: ContentState | undefined): void {
  if (!state) return;
  toggle.textContent = state.active ? t("showOriginal") : t("translatePage");
  const [key, ...subs] = engineNote(state.engines, settings.serverUrl) ?? [];
  engine.hidden = !key;
  engine.textContent = key ? t(key, ...subs) : "";
  retry.hidden = state.lastError === undefined;
  status.textContent =
    state.lastError !== undefined
      ? t("someParagraphsFailed", state.lastError)
      : state.pending > 0
        ? t("translatingParagraphs", String(state.pending))
        : "";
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

const source = $<HTMLSelectElement>("source");
const target = $<HTMLSelectElement>("target");
source.add(new Option(t("autoDetect"), "auto"));
for (const [code, english] of Object.entries(LANGUAGES)) {
  const name = languageName(code, english);
  source.add(new Option(name, code));
  target.add(new Option(name, code));
}
source.value = settings.sourceLang;
target.value = settings.targetLang;
source.addEventListener("change", () => void updateSettings({ sourceLang: source.value }));
target.addEventListener("change", () => void updateSettings({ targetLang: target.value }));

const always = $<HTMLInputElement>("always");
$("always-label").textContent = hostname ? t("alwaysTranslateHost", hostname) : t("alwaysTranslateThisSite");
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
