# Store listing

Text to paste into the Chrome Web Store developer dashboard and addons.mozilla.org (AMO). Images are in this directory:

| File | Use |
| --- | --- |
| `icon-store.png` (128×128) | Chrome Web Store icon |
| `promo-small.png` (440×280) | Chrome Web Store small promo tile |
| `screenshots/*.png` (1280×800) | Screenshots, both stores |

Regenerate them with `pnpm icons` and `pnpm store:screenshots` (the latter needs `pnpm fetch:model`).

## Common

- **Name**: In Situ Translator
- **Category**: Chrome: Tools / AMO: Language Support
- **Homepage / support URL**: https://github.com/natsukium/in-situ-translator
- **Support (issues)**: https://github.com/natsukium/in-situ-translator/issues
- **Privacy policy URL**: https://github.com/natsukium/in-situ-translator/blob/main/PRIVACY.md
- **License** (AMO): Apache License 2.0

### Summary — English (132 characters max)

> Private AI page translation with no cloud. Runs in your browser, even offline, or on your own server. Keeps layout and links intact.

### Summary — Japanese (132 characters max)

> クラウドに送らないAIページ翻訳。ブラウザー内（オフラインでも可）か自分のサーバーで翻訳し、レイアウトやリンクも崩しません。

### Description (English)

```
In Situ Translator translates web pages with AI that runs on your own device or your own server, not in someone else's cloud. The text of the pages you read is never sent to a cloud translation service or to the developer: it stays on your device or goes only to the server you set up.

Two private ways to translate:
• Right in your browser: Download the translation model (PLaMo 3 Translate, about 550 MB) once. From then on, translation runs entirely on your computer using WebGPU, and it keeps working offline.
• Your own server (optional): If you run a local or self-hosted AI server (such as Ollama, LM Studio, llama.cpp, or vLLM), connect to it for faster translations or your preferred model. The in-browser model can take over automatically whenever your server is unavailable.

No account, no API key, no subscription, no tracking, and no ads.

Pages are translated in place: layout, links, and formatting stay intact, and you can switch back to the original text at any time.

Key features
• Smooth, on-demand reading: Translates what is on your screen first and continues as you scroll, including newly loaded content and dynamic pages.
• Instant original preview: Hover over translated text to see the original (or tap it on touch devices).
• Translate what you need: Translate the whole page, just selected text, or click a specific section of a page.
• Always translate favorite sites: Automatically translate chosen websites whenever you visit them.
• Local translation cache: Previously translated text is saved on your device so revisiting pages is instant.
• Keyboard shortcuts: Alt+Shift+T (translate page / show original), Alt+Shift+S (translate selection), Alt+Shift+E (pick a section).

Notes
• In-browser translation requires a WebGPU-capable desktop browser (Chrome, or Firefox 153 and later). On Linux, WebGPU may have to be enabled in the browser's settings first; see the README. Firefox for Android supports server translation only.
• The in-browser model is downloaded once from Hugging Face and is provided under the PLaMo Community License.
```

### Description (Japanese)

```
In Situ Translator は、クラウドではなく、お使いの端末やご自身のサーバーで動く AI で Web ページを翻訳する拡張機能です。読んでいるページの文章が、外部の翻訳サービスや開発者に送られることはありません。文章は端末の中にとどまるか、ご自身で設定したサーバーにだけ送られます。

プライバシーを守れる 2 つの翻訳方法を選べます。
• ブラウザー内で翻訳: 翻訳モデル（PLaMo 3 Translate、約 550 MB）を一度ダウンロードすれば、以降は WebGPU を使ってお使いのパソコンの中だけで翻訳します。インターネットに接続していなくても使えます。
• 自分の翻訳サーバーを使う（任意）: Ollama、LM Studio、llama.cpp、vLLM など、手元や自宅のサーバーで動かしている OpenAI 互換の AI サーバーに接続できます。サーバーが止まっているときだけブラウザー内翻訳に自動で切り替えることもできます。

アカウント登録や API キーは不要です。サブスクリプション、アクセス解析、広告も一切ありません。

翻訳はページの中でそのまま行われます。レイアウト、リンク、文字の装飾は崩れず、いつでも元の文章に戻せます。

主な機能
• 見えている場所からすぐ翻訳: 画面に表示されている部分から優先して翻訳し、スクロールに合わせて続きを翻訳します。途中で読み込まれるコンテンツにも対応しています。
• 原文をすぐ確認: 訳文にマウスカーソルを重ねるだけで原文を表示できます（スマートフォンやタブレットではタップで表示）。
• 範囲を選んで翻訳: ページ全体だけでなく、選択したテキストや、クリックで選んだ部分だけを翻訳できます。
• サイトの自動翻訳: 指定したサイトを開くたびに自動で翻訳できます。
• ローカルキャッシュ: 一度翻訳した文章は端末内に保存されるため、同じページをもう一度開いたときはすぐに表示されます。
• キーボードショートカット: Alt+Shift+T（ページ翻訳／原文に戻す）、Alt+Shift+S（選択範囲を翻訳）、Alt+Shift+E（部分を選んで翻訳）。

ご注意
• ブラウザー内翻訳には、WebGPU に対応したデスクトップ版ブラウザー（Chrome、または Firefox 153 以降）が必要です。Linux では、先にブラウザーの設定で WebGPU を有効にする必要がある場合があります（README を参照）。Firefox for Android ではサーバー翻訳のみ利用できます。
• ブラウザー内翻訳のモデルは Hugging Face から一度だけダウンロードします。このモデルには PLaMo Community License が適用されます。
```

## Chrome Web Store: Privacy practices tab

### Single purpose

```
Translates the text of web pages in place, using a translation server the user configures or a translation model that runs in the browser.
```

### Permission justifications

- **storage**
  ```
  Stores the user's settings (server URL, model, languages, sites to always translate), a local cache of translations, and the downloaded in-browser translation model.
  ```
- **contextMenus**
  ```
  Adds "Translate selection", "Pick element to translate", "Translate page" and "Show original" to the right-click menu.
  ```
- **offscreen**
  ```
  Runs the in-browser translation model (WebAssembly workers on WebGPU) in an offscreen document. The service worker is shut down when idle, which would unload the ~520 MiB model after every pause; the offscreen document keeps it loaded.
  ```
- **scripting**
  ```
  Chrome adds content scripts only to pages loaded after the extension is installed or updated. When the user asks to translate a tab that was already open, the extension injects its own bundled content script into that tab instead of asking the user to reload it.
  ```
- **Host permission (<all_urls>)**
  ```
  The user can translate any page they visit, from the popup, context menu or a keyboard shortcut, and can set sites to be translated automatically. The content script must read the page's text and replace it with the translation on every site. Host access also lets the extension call the translation server at the address the user enters, which can be any host (often localhost or a LAN address).
  ```
- **Remote code**: No, I am not using remote code. (The WebAssembly engine is bundled; the model downloaded from Hugging Face is data, not code.)

### Data usage

Check **Website content** only: the text of pages the user translates is sent to the server the user configures, which is not operated by the developer.

Certify all three:
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

## AMO

- **Source code**: upload the `*-sources.zip` that `pnpm zip:firefox` produces next to the extension zip. The build steps for the reviewer are in [amo-review-notes.md](amo-review-notes.md); paste its "Notes to reviewer" section into the review notes field.
- **Data collection**: the manifest declares `none`. Page text goes only to a server whose URL the user enters, which neither the developer nor a third party chosen by the developer operates.
