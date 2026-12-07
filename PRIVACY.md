# Privacy Policy

In Situ Translator is built to keep your reading private. It does not collect, store, or share personal data with its developer or any third party, and it includes no analytics, tracking, or advertising.

## What is sent over the network

- **When translating with the in-browser model**: translation runs entirely on your device. No page text is sent anywhere. To use this mode, you can choose to download the PLaMo 3 Translate model file once from Hugging Face (`huggingface.co`). That download is an ordinary file request with no page content or personal data attached; Hugging Face's own privacy policy applies to that download.
- **When translating with your own server**: text from the pages you translate is sent only to the server address you configure in Settings (by default `http://localhost:8000`, a server running on your own computer). Text is sent only when you trigger a translation — through the popup, the right-click menu, a keyboard shortcut, or a site you chose to always translate. Nothing is sent to the developer.

The extension makes no other network requests.

## What is stored on your device

- **Your settings** (such as server address, language choices, and sites set to always translate), stored in your browser. If you have browser sync enabled, your browser may sync these settings to your own account.
- **A local translation cache**, so previously translated text loads instantly without translating it again. You can clear this cache at any time in Settings.
- **The downloaded translation model** (if you choose to download it), stored locally in your browser.

All locally stored data is removed when you uninstall the extension.

## Why the extension asks for its permissions

- **Access to all websites**: lets the extension read and replace text on any page you choose to translate, and lets it connect to the translation server address you enter.
- **Storage**: saves your settings, local translation cache, and downloaded translation model on your device.
- **Context menus**: adds translation options to your browser's right-click menu.
- **Scripting (Chrome only)**: lets the extension translate tabs that were already open when it was installed or updated, without reloading them.
- **Offscreen documents (Chrome only)**: keeps the in-browser translation model running smoothly in the background while you browse.

## Contact

If you have questions about this privacy policy, please open an issue at <https://github.com/natsukium/in-situ-translator/issues>.

Last updated: 2026-12-03
