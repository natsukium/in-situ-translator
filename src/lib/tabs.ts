import { browser } from "wxt/browser";
import type { ScriptPublicPath } from "wxt/utils/inject-script";
import type { ContentCommand, ContentState } from "./messages";

/**
 * Sends a command to a tab's content script, injecting the script first if the tab has none.
 * Chrome does not add content scripts to tabs that were open before the extension was installed
 * or updated; Firefox does, and there `scripting` is absent and the first failure stands.
 */
export async function sendToTab(tabId: number, cmd: ContentCommand): Promise<ContentState> {
  const ask = () => browser.tabs.sendMessage(tabId, cmd) as Promise<ContentState>;
  try {
    return await ask();
  } catch (e) {
    if (!browser.scripting) throw e;
  }
  const target = { tabId };
  const [script] = browser.runtime.getManifest().content_scripts ?? [];
  await Promise.all([
    browser.scripting.insertCSS({ target, files: script?.css ?? [] }),
    browser.scripting.executeScript({ target, files: (script?.js ?? []) as ScriptPublicPath[] }),
  ]);
  return ask();
}
