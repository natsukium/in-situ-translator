import { command, configure, expect, test } from "./fixtures";

const PARAGRAPHS = 60;
const tallPage = `<style>p { height: 300px; margin: 0 }</style>${Array.from({ length: PARAGRAPHS }, (_, i) => `<p>Paragraph ${i}</p>`).join("")}`;
const index = (text: string) => Number(/Paragraph (\d+)/.exec(text)?.[1]);

test("serves what the reader looks at, withdrawing queued requests they scrolled past", async ({ page, background, server }) => {
  await configure(background, server, { concurrency: 1 });
  await page.goto(server.page("/tall.html", tallPage));
  server.hold();
  await command(background, page, { type: "translate-page" });

  // One request runs; the rest of the first screen waits in the queue behind it.
  await expect.poll(() => server.received.length).toBe(1);
  const firstScreen = new Set(await page.locator("p").evaluateAll((ps) => ps.filter((p) => p.getBoundingClientRect().top < innerHeight * 1.5).map((p) => p.textContent!)));
  expect(firstScreen.has(server.received[0]!.text)).toBe(true);

  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  const lastScreen = await page.locator("p").evaluateAll((ps) => ps.filter((p) => p.getBoundingClientRect().bottom > 0 && p.getBoundingClientRect().top < innerHeight).map((p) => p.textContent!));
  // The withdrawals are messages within the extension; give them time to land before the slot frees up.
  await page.waitForTimeout(500);
  server.release();

  for (const text of lastScreen) await expect(page.getByText(`[ja] ${text}`)).toBeVisible();
  // The request already running is finished rather than thrown away.
  await expect(page.getByText(`[ja] ${server.received[0]!.text}`)).toHaveCount(1);
  const later = server.received.slice(1).map((c) => c.text);
  expect(later.filter((t) => firstScreen.has(t)), "withdrawn requests reached the server").toEqual([]);
  // Nothing between the two screens was ever on screen, so nothing there was requested.
  expect(later.every((t) => index(t) > PARAGRAPHS / 2)).toBe(true);
});

test("requests the paragraph at the middle of the viewport before those in the margins", async ({ page, background, server }) => {
  await configure(background, server, { concurrency: 1 });
  await page.goto(server.page("/middle.html", tallPage));
  await page.evaluate(() => scrollTo(0, 3000));
  server.hold();
  await command(background, page, { type: "translate-page" });
  await expect.poll(() => server.received.length).toBe(1);
  const middle = await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)!.textContent);
  expect(server.received[0]!.text).toBe(middle);
});
