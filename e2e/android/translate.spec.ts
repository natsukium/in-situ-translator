import { expect, test } from "./fixtures";

const PAGE = `<h1>Getting started</h1><p>Read the <a href="/guide">guide</a> first.</p>`;
/** Lays the page out for the phone's width, as mobile sites do, rather than zoomed out from 980px. */
const MOBILE = `<meta name="viewport" content="width=device-width">`;

test("translates a site set to always translate through the server, keeping its links", async ({ fenix, server }) => {
  await fenix.configure(server, { alwaysTranslate: ["127.0.0.1"] });
  await fenix.goto(server.page("/always.html", PAGE, MOBILE));
  await expect.poll(() => fenix.text("h1")).toBe("[ja] Getting started");
  await expect.poll(() => fenix.text("p")).toBe("[ja] Read the guide first.");
  expect(await fenix.html("p")).toContain(`<a href="/guide">guide</a>`);
});

test("translates the page and shows the original from the popup opened through the main menu", async ({ fenix, server }) => {
  await fenix.configure(server);
  await fenix.goto(server.page("/popup.html", PAGE, MOBILE));

  let popup = await fenix.openPopup();
  expect(popup.toggle.text).toBe("Translate page");
  await popup.tap(popup.toggle);
  await expect.poll(() => popup.label("toggle")).toBe("Show original");
  await popup.close();
  await expect.poll(() => fenix.text("h1")).toBe("[ja] Getting started");
  await expect.poll(() => fenix.text("p")).toBe("[ja] Read the guide first.");

  popup = await fenix.openPopup();
  await expect.poll(() => popup.label("toggle")).toBe("Show original");
  await popup.tap(popup.toggle);
  await expect.poll(() => popup.label("toggle")).toBe("Translate page");
  await popup.close();
  expect(await fenix.text("h1")).toBe("Getting started");
  expect(await fenix.html("p")).toBe(`Read the <a href="/guide">guide</a> first.`);
});

test("a tap on translated text shows its original, another tap on it hides it, and a tap elsewhere hides it", async ({ fenix, server }) => {
  await fenix.configure(server, { alwaysTranslate: ["127.0.0.1"] });
  await fenix.goto(server.page("/tap.html", `<h1>Getting started</h1><p>Read the manual first.</p><div style="height: 50vh"></div>`, MOBILE));
  await expect.poll(() => fenix.text("p")).toBe("[ja] Read the manual first.");

  await fenix.touch("h1", { x: 0.1, y: 0.5 });
  await expect.poll(() => fenix.tooltip()).toBe("Getting started");
  await fenix.touch("h1", { x: 0.2, y: 0.5 });
  await expect.poll(() => fenix.tooltip()).toBeUndefined();

  await fenix.touch("h1", { x: 0.1, y: 0.5 });
  await expect.poll(() => fenix.tooltip()).toBe("Getting started");
  await fenix.touch("p", { x: 0.1, y: 0.5 });
  await expect.poll(() => fenix.tooltip()).toBe("Read the manual first.");

  await fenix.touch("div");
  await expect.poll(() => fenix.tooltip()).toBeUndefined();
});
