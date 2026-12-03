#!/usr/bin/env bun
// Local stdio MCP server serving this repository's skills through the MCP
// Skills extension (SEP-2640, io.modelcontextprotocol/skills).
// Wire format: newline-delimited JSON-RPC 2.0 on stdin/stdout; logs go to stderr.
// Zero dependencies. Repo root is resolved from this file's location.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const EXT = "io.modelcontextprotocol/skills";
const GROUPS = ["skills/stages", "skills/reason", "skills/tools"];
// Legacy (initialize-handshake) era only. server/discover is deliberately absent:
// a dual-era stdio client probes it first and falls back to initialize on any
// error that is not a recognized modern error (2026-07-28 versioning page), so
// -32601 lands it on the initialize path this server implements and tests.
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST = VERSIONS[0];
const SERVER_INFO = { name: "monoharness-skills", version: "0.1.0" };
const CACHE = { ttlMs: 60000, cacheScope: "public" };
// Dotfiles (.DS_Store, .git, the validator's .validation-report.json) are never served.
const SKIP = new Set(["__pycache__", "node_modules"]);
const ROOT = realpathSync(join(import.meta.dir, "..", ".."));
const CAPABILITIES = { resources: {}, extensions: { [EXT]: {} } };

class RpcError extends Error {
  constructor(public code: number, message: string) { super(message); }
}
const invalid = (m: string) => new RpcError(-32602, m);

type FileEntry = { rel: string; abs: string; bytes: Buffer };
type Skill = { name: string; dir: string; frontmatter: Record<string, unknown>; files: FileEntry[] };

const isInside = (child: string, parent: string) =>
  child === parent || child.startsWith(parent + sep);

function walk(skillDir: string, dir: string, out: FileEntry[]) {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(".") || SKIP.has(name)) continue;
    const abs = join(dir, name);
    const st = lstatSync(abs);
    let real = abs;
    if (st.isSymbolicLink()) {
      try { real = realpathSync(abs); } catch { continue; }      // dangling link
      if (!isInside(real, skillDir)) continue;                  // link escapes the skill dir
    }
    const rst = statSync(real);
    if (rst.isDirectory()) {
      if (!st.isSymbolicLink()) walk(skillDir, abs, out);
    } else if (rst.isFile()) {
      out.push({ rel: relative(skillDir, abs).split(sep).join("/"), abs: real, bytes: readFileSync(real) });
    }
  }
}

function parseFrontmatter(text: string): Record<string, unknown> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text.replace(/^﻿/, ""));
  if (!m) throw new Error("SKILL.md has no YAML frontmatter");
  const fm = (Bun as any).YAML.parse(m[1]);
  if (!fm || typeof fm !== "object" || Array.isArray(fm)) throw new Error("frontmatter is not a mapping");
  return fm as Record<string, unknown>;
}

function loadSkills(): Map<string, Skill> {
  const skills = new Map<string, Skill>();
  for (const group of GROUPS) {
    const gdir = join(ROOT, group);
    let names: string[] = [];
    try { names = readdirSync(gdir).sort(); } catch { continue; }
    for (const name of names) {
      const dir = join(gdir, name);
      try { if (lstatSync(dir).isSymbolicLink() || !statSync(dir).isDirectory()) continue; } catch { continue; }
      let skillMd: Buffer;
      try { skillMd = readFileSync(join(dir, "SKILL.md")); } catch { continue; }
      try {
        const frontmatter = parseFrontmatter(skillMd.toString("utf8"));
        if (frontmatter.name !== name) throw new Error("frontmatter name " + JSON.stringify(frontmatter.name) + " != dir " + name);
        if (skills.has(name)) throw new Error("duplicate skill name " + name);
        const realDir = realpathSync(dir);
        const files: FileEntry[] = [];
        walk(realDir, realDir, files);
        skills.set(name, { name, dir: realDir, frontmatter, files });
      } catch (e) {
        console.error("skill-mirror: skipping " + group + "/" + name + ": " + (e as Error).message);
      }
    }
  }
  return skills;
}

const uriOf = (skill: string, rel: string) => "skill://" + skill + "/" + rel.split("/").map(encodeURIComponent).join("/");
const digest = (b: Buffer) => "sha256:" + createHash("sha256").update(b).digest("hex");

function entry(s: Skill) {
  return {
    uri: uriOf(s.name, "SKILL.md"),
    frontmatter: s.frontmatter,
    resources: s.files.map((f) => ({ uri: uriOf(s.name, f.rel), digest: digest(f.bytes), size: f.bytes.length })),
  };
}

// Parse skill://<name>/<path> by hand: new URL() would normalise ".." away.
function resolveUri(uri: unknown, skills: Map<string, Skill>): { skill: Skill; file: FileEntry } {
  if (typeof uri !== "string") throw invalid("uri must be a string");
  if (!uri.startsWith("skill://")) throw invalid("unknown resource: " + uri);
  const raw = uri.slice("skill://".length);
  if (raw.includes("?") || raw.includes("#")) throw invalid("query or fragment not allowed: " + uri);
  let segs: string[];
  try { segs = raw.split("/").map((s) => decodeURIComponent(s)); } catch { throw invalid("malformed uri: " + uri); }
  if (segs.length < 2) throw invalid("unknown resource: " + uri);
  for (const s of segs) {
    if (s === "" || s === "." || s === ".." || s.includes("/") || s.includes("\\") || s.includes("\0") || /^[A-Za-z]:/.test(s))
      throw invalid("path escapes the skill directory: " + uri);
  }
  const [name, ...rest] = segs;
  const skill = skills.get(name);
  if (!skill) throw invalid("unknown skill: " + uri);
  const rel = rest.join("/");
  const file = skill.files.find((f) => f.rel === rel);
  if (!file) throw invalid("unknown resource: " + uri);
  let real: string;
  try { real = realpathSync(join(skill.dir, ...rest)); } catch { throw invalid("unknown resource: " + uri); }
  if (!isInside(real, skill.dir)) throw invalid("path escapes the skill directory: " + uri);
  return { skill, file };
}

const MIME: Record<string, string> = {
  md: "text/markdown", sh: "text/x-shellscript", py: "text/x-python", ts: "text/typescript",
  js: "text/javascript", json: "application/json", yaml: "application/yaml", yml: "application/yaml",
  txt: "text/plain", toml: "application/toml", html: "text/html", css: "text/css",
};
const mimeOf = (rel: string) => MIME[rel.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";

function contentOf(uri: string, rel: string, bytes: Buffer) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (Buffer.from(text, "utf8").equals(bytes)) return { uri, mimeType: mimeOf(rel), text };
  } catch {}
  return { uri, mimeType: mimeOf(rel), blob: bytes.toString("base64") };
}

function handle(method: string, params: any): unknown {
  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      return {
        protocolVersion: VERSIONS.includes(asked) ? asked : LATEST,
        capabilities: CAPABILITIES,
        serverInfo: SERVER_INFO,
      };
    }
    case "ping":
      return {};
    case "skills/list":
      return { resultType: "complete", skills: [...loadSkills().values()].map(entry), ...CACHE };
    case "skills/get": {
      const uri = params?.uri;
      const skills = loadSkills();
      const { skill, file } = resolveUri(uri, skills);
      if (file.rel !== "SKILL.md") throw invalid("not a SKILL.md uri: " + uri);
      return { resultType: "complete", skill: entry(skill), ...CACHE };
    }
    case "resources/list": {
      const resources = [];
      for (const s of loadSkills().values())
        for (const f of s.files)
          resources.push(f.rel === "SKILL.md"
            ? { uri: uriOf(s.name, f.rel), name: s.name, description: s.frontmatter.description, mimeType: "text/markdown", size: f.bytes.length }
            : { uri: uriOf(s.name, f.rel), name: s.name + "/" + f.rel, mimeType: mimeOf(f.rel), size: f.bytes.length });
      return { resources, ...CACHE };
    }
    case "resources/read": {
      const { file } = resolveUri(params?.uri, loadSkills());
      return { resultType: "complete", contents: [contentOf(params.uri, file.rel, file.bytes)], ...CACHE };
    }
    default:
      throw new RpcError(-32601, "method not found: " + method);
  }
}

function send(msg: unknown) { process.stdout.write(JSON.stringify(msg) + "\n"); }

function onLine(line: string) {
  if (!line.trim()) return;
  let msg: any;
  try { msg = JSON.parse(line); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); }
  if (!msg || typeof msg !== "object" || typeof msg.method !== "string") {
    if (msg && "id" in msg && !("result" in msg) && !("error" in msg))
      send({ jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32600, message: "invalid request" } });
    return;
  }
  const isNotification = !("id" in msg);
  if (isNotification) return; // notifications/initialized and friends need no reply
  try {
    send({ jsonrpc: "2.0", id: msg.id, result: handle(msg.method, msg.params) });
  } catch (e) {
    const code = e instanceof RpcError ? e.code : -32603;
    send({ jsonrpc: "2.0", id: msg.id, error: { code, message: (e as Error).message } });
  }
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  let i: number;
  while ((i = buf.indexOf("\n")) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
});
process.stdin.on("end", () => { if (buf) onLine(buf); });
