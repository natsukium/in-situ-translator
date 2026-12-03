import { command, configure, expect, test } from "./fixtures";

const ROUNDS = 20;
const BATCH = 40;

test("does not hold on to nodes an infinite-scroll page throws away", async ({ page, context, background, server }) => {
  await configure(background, server);
  await page.goto(server.page("/feed.html", `<main id="feed"></main>`));
  await command(background, page, { type: "translate-page" });
  const cdp = await context.newCDPSession(page);

  /** Appends a batch at the bottom, waits for it to be translated, and drops the previous one. */
  const scrollOnce = async (round: number) => {
    await page.evaluate(
      ({ round, size }) => {
        const feed = document.getElementById("feed")!;
        for (const old of [...feed.children]) old.remove();
        for (let i = 0; i < size; i++) {
          const item = document.createElement("article");
          item.innerHTML = `<h2>Post ${round}-${i}</h2><p>Body of post <a href="#">${round}</a> number ${i}</p>`;
          feed.append(item);
        }
      },
      { round, size: BATCH },
    );
    await expect(page.locator("#feed p").first()).toHaveText(new RegExp(`^\\[ja\\] Body of post ${round} number 0`));
  };
  const liveNodes = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Memory.getDOMCounters")).nodes;
  };

  for (let round = 0; round < 5; round++) await scrollOnce(round);
  const warm = await liveNodes();
  for (let round = 5; round < ROUNDS; round++) await scrollOnce(round);
  const after = await liveNodes();
  // A leak keeps each round's ~10 nodes per post alive: hundreds per round, thousands in total.
  expect(after - warm).toBeLessThan(BATCH * 10);
});
