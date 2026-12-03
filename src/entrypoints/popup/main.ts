import { browser } from "wxt/browser";
import { languageName, localizeDocument, t } from "@/lib/i18n";
import { LANGUAGES } from "@/lib/languages";
import type { ContentCommand, ContentState } from "@/lib/messages";
import { getSettings, updateSettings } from "@/lib/settings";

localizeDocument();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const toggle = $<HTMLButtonElement>("toggle");
const status = $<HTMLParagraphElement>("status");

const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
const hostname = tab?.url ? new URL(tab.url).hostname : "";

async function send(cmd: ContentCommand): Promise<ContentState | undefined> {
  if (tab?.id === undefined) return undefined;
  try {
    return (await browser.tabs.sendMessage(tab.id, cmd)) as ContentState;
  } catch {
    status.textContent = t("pageCannotBeTranslated");
    for (const b of document.querySelectorAll("button")) b.disabled = true;
    return undefined;
  }
}

function render(state: ContentState | undefined): void {
  toggle.textContent = state?.active ? t("showOriginal") : t("translatePage");
}

toggle.addEventListener("click", async () => {
  const state = await send({ type: "get-state" });
  render(await send({ type: state?.active ? "restore" : "translate-page" }));
});
$("selection").addEventListener("click", async () => {
  render(await send({ type: "translate-selection" }));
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
  const current = (await getSettings()).alwaysTranslate.filter((h) => h !== hostname);
  await updateSettings({ alwaysTranslate: always.checked ? [...current, hostname] : current });
  if (always.checked) render(await send({ type: "translate-page" }));
});

render(await send({ type: "get-state" }));
