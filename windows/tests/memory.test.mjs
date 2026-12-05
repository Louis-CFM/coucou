// Memory (src/core/memory.ts): what the Coucou window's Memory pages ask
// coucou-brain, and the pure logic they draw with.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MemoryError, isMine, parseReply, searchArgs, highlight, kindColor, kindName, usageItems, usageHasData, shortDate,
  project, hit, nodeColor,
} from "../src/core/memory.ts";

test("a search is one page of brain search, filtered by source unless All", () => {
  assert.deepEqual(searchArgs("  hooks windows ", "all", 0),
    ["search", "hooks windows", "--json", "--limit", "20", "--offset", "0"]);
  assert.deepEqual(searchArgs("hooks", "code", 40, 10),
    ["search", "hooks", "--json", "--limit", "10", "--offset", "40", "--source", "code"]);
  assert.equal(searchArgs("   ", "all", 0), null);
});

test("a query brain would read as an option loses its leading dashes", () => {
  assert.equal(searchArgs("--help", "all", 0)?.[1], "help");
  assert.equal(searchArgs("---", "all", 0), null);
});

test("a lone error reply becomes an error, anything else is the answer", () => {
  assert.deepEqual(parseReply('{"total":1,"results":[]}'), { total: 1, results: [] });
  assert.deepEqual(parseReply('{"error":"x","total":0}'), { error: "x", total: 0 });
  assert.throws(() => parseReply('{"error":"Index missing"}'), (e) => e instanceof MemoryError && e.message === "Index missing");
  assert.throws(() => parseReply("boom"), MemoryError);
});

test("the user's messages are brain's human ones, the rest are Claude's", () => {
  assert.equal(isMine("human"), true);
  assert.equal(isMine("user"), true);
  assert.equal(isMine("claude"), false);
  assert.equal(isMine("assistant"), false);
});

test("the query's words light up, any case, two letters or more", () => {
  assert.deepEqual(highlight("Fix the Hook in hooks.rs", "hook"),
    [["Fix the ", false], ["Hook", true], [" in ", false], ["hook", true], ["s.rs", false]]);
  assert.deepEqual(highlight("a b c", "a"), [["a b c", false]]);
  assert.deepEqual(highlight("", "x"), []);
  assert.deepEqual(highlight("worktree", "work tree"), [["worktree", true]]);
});

test("kinds of memory keep the Mac's colours and English names", () => {
  assert.equal(kindColor("décision"), "#A78BFA");
  assert.equal(kindName("préf"), "Preference");
  assert.equal(kindName("tâche"), "Task");
  assert.equal(kindName("autre"), "Memory");
  assert.equal(nodeColor("lecon"), kindColor("leçon"));
});

const report = {
  memories: 10, used: 3, uses30: 7, picks30: 1, sessions30: 4, days: [],
  top: { week: [{ id: "w" }] }, useful: [{ id: "u" }], unused: [{ id: "n" }], unusedCount: 1,
  archived: [], archivedCount: 0, projects: [],
};

test("the Usage lists read from the report, by period for Most used", () => {
  assert.deepEqual(usageItems(report, "useful", "all").map((i) => i.id), ["u"]);
  assert.deepEqual(usageItems(report, "used", "week").map((i) => i.id), ["w"]);
  assert.deepEqual(usageItems(report, "used", "year"), []);
  assert.deepEqual(usageItems(report, "never", "all").map((i) => i.id), ["n"]);
  assert.equal(usageHasData(null), false);
  assert.equal(usageHasData({ ...report, used: 0 }), false);
  assert.equal(usageHasData({ ...report, used: 0, archivedCount: 2 }), true);
});

test("odd dates stay as they are", () => {
  assert.equal(shortDate("yesterday", "en"), "yesterday");
  assert.match(shortDate("2026-11-30", "en"), /2026/);
});

const nodes = [
  { id: "me", kind: "moi", label: "You", x: 0, y: 0, z: 0 },
  { id: "near", kind: "conv", label: "Near", x: 0, y: 0, z: 10 },
  { id: "far", kind: "conv", label: "Far", x: 0, y: 0, z: -10 },
  { id: "right", kind: "projet", label: "Right", x: 10, y: 0, z: 0 },
  { id: "nowhere", kind: "conv", label: "No position" },
];

test("the graph lays flat around the centre, far nodes first; the pointer picks the nearest", () => {
  const points = project(nodes, 400, 300, 0, 0);
  const at = Object.fromEntries(points.map((p) => [p.node.id, p]));
  assert.equal(points[0].node.id, "far");
  assert.equal(points.at(-1).node.id, "near");
  assert.deepEqual([at.nowhere.x, at.nowhere.y], [200, 150]);
  assert.equal(at.right.x, 200 + 126);
  assert.equal(project(nodes, 400, 300, 0, 0, 2).find((p) => p.node.id === "right").x, 200 + 252);
  assert.equal(hit(points, 330, 150)?.node.id, "right");
  assert.equal(hit(points, 20, 20), null);
});
