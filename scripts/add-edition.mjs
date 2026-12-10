#!/usr/bin/env node
/**
 * add-edition.mjs —— 往 AI 日报 index.html 的 EDITIONS 数组头部插入新一期
 *
 * 用法：
 *   node scripts/add-edition.mjs draft.json            # 校验 + 写入 index.html
 *   node scripts/add-edition.mjs draft.json --dry      # 只校验，不写文件
 *   node scripts/add-edition.mjs draft.json --push     # 写入 + git commit + push
 *
 * draft.json 结构：
 * {
 *   "date": "2026-12-12",
 *   "keywords": ["关键词1", "关键词2", "关键词3", "关键词4", "关键词5"],
 *   "items": [
 *     { "cat": "model", "time": "2026-12-12 08:20", "hot": "头条", "featured": true,
 *       "title": "...", "short": "≤100字", "source": "...",
 *       "tags": ["a","b","c"], "points": ["...","..."], "body": ["...","..."] }
 *   ]
 * }
 *
 * cat 只能是 model（模型发布）/ policy（政策监管）/ industry（行业新闻）
 */

import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const HTML = resolve(ROOT, "index.html");

const args = process.argv.slice(2);
const draftPath = args.find(a => !a.startsWith("--"));
const DRY = args.includes("--dry");
const PUSH = args.includes("--push");

if (!draftPath) {
  console.error("用法: node scripts/add-edition.mjs draft.json [--dry] [--push]");
  process.exit(1);
}

const CATS = new Set(["model", "policy", "industry"]);
const MAX_SHORT = 100;

const errors = [];
const warns = [];
const fail = m => errors.push(m);

/* ---------- 读取草稿 ---------- */
let draft;
try {
  draft = JSON.parse(readFileSync(resolve(process.cwd(), draftPath), "utf8"));
} catch (e) {
  console.error("草稿读取/解析失败:", e.message);
  process.exit(1);
}

/* ---------- 读取 index.html 中的 EDITIONS ---------- */
const html = readFileSync(HTML, "utf8");
const START = "const EDITIONS = [";
const s = html.indexOf(START);
if (s < 0) {
  console.error("找不到 `const EDITIONS = [`，index.html 结构可能被改动");
  process.exit(1);
}
const endMarker = "\n];";
const e = html.indexOf(endMarker, s);
if (e < 0) {
  console.error("找不到 EDITIONS 数组结束标记 `\\n];`");
  process.exit(1);
}
const arrayInner = html.slice(s + START.length, e); // 不含结尾 `];`
let editions;
try {
  editions = new Function("return [" + arrayInner + "]")();
} catch (err) {
  console.error("已有 EDITIONS 解析失败（文件可能被改坏）:", err.message);
  process.exit(1);
}

/* ---------- 校验草稿 ---------- */
const dateRe = /^\d{4}-\d{2}-\d{2}$/;
if (!dateRe.test(draft.date || "")) fail(`date 格式应为 YYYY-MM-DD，收到: ${draft.date}`);
const dt = new Date(draft.date + "T00:00:00");
if (isNaN(dt)) fail("date 不是合法日期");
if (editions.some(x => x.date === draft.date)) fail(`该日期已存在：${draft.date}`);

const latest = editions[0];
if (latest && draft.date <= latest.date) {
  fail(`新一期日期必须晚于最新一期（${latest.date}），当前草稿 ${draft.date}`);
}

if (!Array.isArray(draft.keywords) || draft.keywords.length < 3 || draft.keywords.length > 8) {
  fail(`keywords 应为 3–8 个，当前 ${(draft.keywords || []).length}`);
}

const items = draft.items;
if (!Array.isArray(items)) {
  fail("items 必须是数组");
} else {
  if (items.length < 6) fail(`items 至少 6 条（建议 12–23 条），当前 ${items.length}`);
  if (items.length > 30) fail(`items 最多 30 条，当前 ${items.length}`);

  const catCount = { model: 0, policy: 0, industry: 0 };
  let featuredCount = 0;

  items.forEach((it, i) => {
    const tag = `items[${i}]`;
    if (!CATS.has(it.cat)) fail(`${tag}.cat 非法: ${it.cat}`);
    else catCount[it.cat]++;
    if (!/^(?:\d{4}-\d{2}-\d{2}\s+)?\d{2}:\d{2}$/.test(it.time || "")) fail(`${tag}.time 应为 "YYYY-MM-DD HH:MM" 或 "HH:MM"，收到 ${it.time}`);
    if (!it.title || it.title.length < 8) fail(`${tag}.title 过短或缺失`);
    if (it.title && it.title.length > 46) warns.push(`${tag}.title 偏长（${it.title.length} 字），卡片可能截断`);
    if (typeof it.short !== "string" || !it.short) fail(`${tag}.short 缺失`);
    else if (it.short.length > MAX_SHORT) fail(`${tag}.short 超 ${MAX_SHORT} 字：${it.short.length} 字`);
    if (!it.source) fail(`${tag}.source 缺失`);
    if (!Array.isArray(it.tags) || it.tags.length < 2 || it.tags.length > 4) fail(`${tag}.tags 应为 2–4 个`);
    if (!Array.isArray(it.points) || it.points.length < 2) fail(`${tag}.points 至少 2 条`);
    if (!Array.isArray(it.body) || it.body.length < 2) fail(`${tag}.body 至少 2 段`);
    if (it.body && it.body.join("").length < 200) warns.push(`${tag}.body 偏短（${it.body.join("").length} 字）`);
    if (it.featured) featuredCount++;
  });

  if (featuredCount > 1) fail(`featured 只能有 1 条，当前 ${featuredCount} 条`);
  if (featuredCount === 0) warns.push("没有 featured 头条，首页会缺少跨栏大卡");
  ["model", "policy", "industry"].forEach(c => {
    if (!catCount[c]) fail(`缺少分类 ${c}，三类内容都要有`);
  });
}

if (errors.length) {
  console.error("校验未通过：");
  errors.forEach(x => console.error("  ✗ " + x));
  if (warns.length) warns.forEach(x => console.warn("  ! " + x));
  process.exit(2);
}
warns.forEach(x => console.warn("  ! " + x));

/* ---------- 组装新一期 ---------- */
const mm = draft.date.slice(5, 7);
const dd = draft.date.slice(8, 10);
const idp = `d${mm}${dd}`;
const issue = Math.max(...editions.map(x => x.issue || 0)) + 1;

const q = v => JSON.stringify(v);
// 发布时刻统一存成 "YYYY-MM-DD HH:MM"；草稿只写 "HH:MM" 时按本期日期补全
const normTime = t => {
  const s = String(t).trim();
  return /^\d{2}:\d{2}$/.test(s) ? `${draft.date} ${s}` : s;
};
const edition = {
  date: draft.date,
  issue,
  keywords: draft.keywords,
  items: items.map((it, i) => ({
    id: `${idp}-${String(i + 1).padStart(2, "0")}`,
    cat: it.cat,
    time: normTime(it.time),
    hot: it.hot || "",
    featured: !!it.featured,
    title: it.title,
    short: it.short,
    source: it.source,
    tags: it.tags,
    points: it.points,
    body: it.body
  }))
};

/* ---------- 按文件既有风格序列化 ---------- */
function serialize(ed) {
  const L = [];
  L.push("  {");
  L.push(`    date: ${q(ed.date)},`);
  L.push(`    issue: ${ed.issue},`);
  L.push(`    keywords: [${ed.keywords.map(q).join(", ")}],`);
  L.push("    items: [");
  ed.items.forEach((it, idx) => {
    const meta = [`id: ${q(it.id)}`, `cat: ${q(it.cat)}`, `time: ${q(it.time)}`];
    if (it.hot) meta.push(`hot: ${q(it.hot)}`);
    if (it.featured) meta.push("featured: true");
    L.push("      {");
    L.push("        " + meta.join(", ") + ",");
    L.push(`        title: ${q(it.title)},`);
    L.push(`        short: ${q(it.short)},`);
    L.push(`        source: ${q(it.source)},`);
    L.push(`        tags: [${it.tags.map(q).join(", ")}],`);
    L.push("        points: [");
    L.push(it.points.map(p => "          " + q(p)).join(",\n"));
    L.push("        ],");
    L.push("        body: [");
    L.push(it.body.map(p => "          " + q(p)).join(",\n"));
    L.push("        ]");
    L.push("      }" + (idx === ed.items.length - 1 ? "" : ","));
  });
  L.push("    ]");
  L.push("  },");
  return L.join("\n");
}

const block = serialize(edition);
const nextHtml =
  html.slice(0, s + START.length) + "\n" + block + html.slice(s + START.length);

/* ---------- 写回前自检 ---------- */
const s2 = nextHtml.indexOf(START);
const e2 = nextHtml.indexOf(endMarker, s2);
let check;
try {
  check = new Function("return [" + nextHtml.slice(s2 + START.length, e2) + "]")();
} catch (err) {
  console.error("写入后语法自检失败，已放弃写入:", err.message);
  process.exit(3);
}
if (check.length !== editions.length + 1) {
  console.error(`自检失败：期数应为 ${editions.length + 1}，实际 ${check.length}`);
  process.exit(3);
}
if (check[0].date !== draft.date) {
  console.error("自检失败：新一期未插入到数组头部");
  process.exit(3);
}

const summary =
  `新一期 ${edition.date} · NO.${edition.issue} · ${edition.items.length} 条` +
  `（模型 ${edition.items.filter(i => i.cat === "model").length} / ` +
  `政策 ${edition.items.filter(i => i.cat === "policy").length} / ` +
  `行业 ${edition.items.filter(i => i.cat === "industry").length}）` +
  `，现共 ${check.length} 期`;

if (DRY) {
  console.log("[dry-run] 校验通过：" + summary);
  process.exit(0);
}

writeFileSync(HTML, nextHtml, "utf8");
console.log("已写入 index.html：" + summary);

if (PUSH) {
  const run = (cmd, argv) =>
    execFileSync(cmd, argv, { cwd: ROOT, stdio: "inherit" });
  run("git", ["add", "index.html"]);
  run("git", ["commit", "-m", `日报 ${edition.date} · NO.${edition.issue}（${edition.items.length} 条）`]);
  run("git", ["push", "origin", "main"]);
  console.log("已提交并推送，Pages 约 20 秒后重建完成。");
}
