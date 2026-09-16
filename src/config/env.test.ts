import assert from "node:assert/strict";
import { test } from "node:test";

import { loadSecrets } from "./env.js";

const base = {
  DISCORD_TOKEN: "t",
  DISCORD_APPLICATION_ID: "1",
  GITHUB_TOKEN: "g",
};

test("HOST is optional and defaults to every interface", () => {
  assert.equal(loadSecrets({ ...base }).httpHost, null);
});

test("HOST narrows the bind when set", () => {
  assert.equal(loadSecrets({ ...base, HOST: "127.0.0.1" }).httpHost, "127.0.0.1");
});
