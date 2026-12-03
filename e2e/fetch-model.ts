/** Downloads the in-browser model once into .cache for the e2e tests. */
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { LOCAL_MODEL_URL } from "../src/lib/local/model.ts";
import { CACHED_MODEL } from "./model.ts";

if (fs.existsSync(CACHED_MODEL)) {
  console.log(`already cached: ${CACHED_MODEL}`);
} else {
  fs.mkdirSync(path.dirname(CACHED_MODEL), { recursive: true });
  const res = await fetch(LOCAL_MODEL_URL);
  if (!res.ok || !res.body) throw new Error(`${LOCAL_MODEL_URL} answered ${res.status}`);
  // Written beside the target and renamed, so an interrupted download is never taken for the model.
  const partial = `${CACHED_MODEL}.part`;
  await pipeline(Readable.fromWeb(res.body as WebReadableStream), fs.createWriteStream(partial));
  fs.renameSync(partial, CACHED_MODEL);
  console.log(`cached: ${CACHED_MODEL}`);
}
