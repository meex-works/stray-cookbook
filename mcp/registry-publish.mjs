#!/usr/bin/env node
// Lists server.json on the official MCP Registry (registry.modelcontextprotocol.io) with the stray.fi DNS login,
// without the mcp-publisher binary. Not shipped in the npm package. Mac only: the key is read from the Keychain.
//
//   node registry-publish.mjs --dry     sign in only
//   node registry-publish.mjs           sign in, then publish server.json
//
// The key is Keychain `mcp-registry-stray`, an Ed25519 seed in hex. Its public half is the TXT record at the
// stray.fi apex: "v=MCPv1; k=ed25519; p=<base64 of the 32-byte public key>". That record proves we own every
// name under fi.stray/*. A release goes: npm publish, then bump both versions in server.json, then run this.
// The registry refuses to publish the same version twice.
import { createPrivateKey, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const REGISTRY = "https://registry.modelcontextprotocol.io";
const DOMAIN = "stray.fi";
const dry = process.argv.includes("--dry");
const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));
const server = read("./server.json");
const pkg = read("./package.json");

if (server.name !== pkg.mcpName) throw new Error(`server.json name ${server.name} ≠ package.json mcpName ${pkg.mcpName}`);
if (server.version !== pkg.version || server.packages[0].version !== pkg.version) throw new Error(`server.json versions must both be ${pkg.version}`);
if (server.description.length > 100) throw new Error("description is over the registry's 100 characters");
// The registry reads the published package, so npm must already serve this version with the same mcpName.
// (--dry only signs in, so it can run before the npm release.)
if (!dry) {
  const npm = await (await fetch(`https://registry.npmjs.org/${pkg.name}/${pkg.version}`)).json().catch(() => ({}));
  if (npm.mcpName !== server.name) throw new Error(`npm doesn't serve ${pkg.name}@${pkg.version} with mcpName ${server.name} yet`);
}

const seed = Buffer.from(execFileSync("security", ["find-generic-password", "-s", "mcp-registry-stray", "-w"]).toString().trim(), "hex");
if (seed.length !== 32) throw new Error("Keychain mcp-registry-stray is not a 32-byte Ed25519 seed");
const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");   // RFC 3339, no fractions, as the registry signs
const signed_timestamp = sign(null, Buffer.from(timestamp), key).toString("hex");

const login = await fetch(`${REGISTRY}/v0/auth/dns`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify({ domain: DOMAIN, timestamp, signed_timestamp }) });
const lt = await login.text();
if (login.status !== 200) throw new Error(`sign-in answered ${login.status}: ${lt.slice(0, 400)}`);
const lj = JSON.parse(lt);
const token = lj.registry_token ?? lj.token ?? lj.access_token;
if (!token) throw new Error(`sign-in answered without a token (fields: ${Object.keys(lj).join(", ")})`);
console.log(`signed in as ${DOMAIN}${lj.expires_at ? `, token until ${lj.expires_at}` : ""}`);
if (dry) process.exit(0);

const res = await fetch(`${REGISTRY}/v0/publish`, { method: "POST",
  headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}`, "user-agent": "stray-registry-publish/1" },
  body: JSON.stringify(server) });
const body = (await res.text()).split(token).join("[token]");
console.log(`publish answered ${res.status}: ${body.slice(0, 800)}`);
if (res.status !== 200 && res.status !== 201) process.exit(1);
