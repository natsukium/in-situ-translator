import { expect, test } from "./fixtures";

test("translates a page through the server from the MV2 background page and restores it", async ({ firefox, server }) => {
  await firefox.configure(server);
  await firefox.goto(server.page("/basic.html", `<h1>Getting started</h1><p>Read the <a href="/guide">guide</a> first.</p>`));
  await firefox.command({ type: "translate-page" });
  await expect.poll(() => firefox.text("h1")).toBe("[ja] Getting started");
  await expect.poll(() => firefox.text("p")).toBe("[ja] Read the guide first.");

  await firefox.command({ type: "restore" });
  await expect.poll(() => firefox.text("h1")).toBe("Getting started");
});

test("drops a page's requests while it is in the back-forward cache and sends them again on return", async ({ firefox, server }) => {
  await firefox.configure(server);
  server.hold();
  await firefox.goto(server.page("/left.html", `<p>Left behind</p>`));
  await firefox.command({ type: "translate-page" });
  await expect.poll(() => server.received.length).toBe(1);

  // Firefox keeps the port of a cached page open, so only the page itself can let go.
  await firefox.goto(server.page("/next.html", `<p>Next page</p>`));
  await expect.poll(() => server.received[0]!.aborted).toBe(true);

  await firefox.back();
  await expect.poll(() => server.received.filter((c) => c.text === "Left behind")).toHaveLength(2);
  server.release();
  await expect.poll(() => firefox.text("p")).toBe("[ja] Left behind");
});
