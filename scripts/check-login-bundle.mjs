import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";

// A successful build can still leave circular imports that throw before
// React attaches the sign-in handler. Evaluate the client entry first.
const assets = new URL("../frontend/.output/public/assets/", import.meta.url);
const files = await readdir(assets);
for (const name of ["index", "auth", "dashboard", "admin"]) {
  const file = files.find((entry) => entry.startsWith(name + "-") && entry.endsWith(".js"));
  assert.ok(file, `Missing built client module for ${name}`);
  const module = await import(new URL(file, assets));
  if (name !== "index") assert.equal(typeof module.component, "function", name);
}
console.log("Login and dashboard client modules initialized successfully.");
