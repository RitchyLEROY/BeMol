#!/usr/bin/env node
/**
 * build-schemas.mjs
 *
 * Reads the glossary notes (Markdown + YAML frontmatter) and bibliography.bib,
 * and writes one JSON file per interactive schema, next to the schema's HTML file.
 *
 * Usage (from the repository root, before `npx quartz build`):
 *   node scripts/build-schemas.mjs
 *
 * Options (all optional):
 *   --content <dir>   folder with the glossary notes      (default: content/glossary)
 *   --root <dir>      Quartz content root, used for URLs  (default: content)
 *   --bib <file>      BibTeX file                         (default: bibliography.bib)
 *   --out <dir>       folder with the schemas' HTML/JSON  (default: quartz/static/schemas)
 *   --config <file>   optional settings, see below        (default: schemas.config.json)
 *
 * Optional schemas.config.json, to also generate a Markdown page that lists the terms of a
 * schema by group, with children indented under their parent (following schparent):
 *   { "pages": { "nmr-1h": { "file": "content/NMR terms.md", "title": "NMR terms",
 *                            "intro": "optional text", "tag": "NMR" } } }
 * With "tag", notes carrying that tag but not part of the schema are listed in a last
 * section, so that no tagged note disappears from the page.
 *
 * Frontmatter read from each note:
 *   title        note title (default: file name)
 *   aliases      other names usable in [[wikilinks]]
 *   definition   general definition, a few sentences ([[links]] and [@keys] allowed)
 *   schemas      list with one entry per schema the note belongs to:
 *     - schname        name of the schema (= name of <schname>.html in --out)   [required]
 *       schparent      "[[Parent note]]" (one parent at most; same schema)
 *       schgroup       group of chips for a root term (default: "Other")
 *       schorder       number, order among siblings (default: alphabetical, last)
 *       schlabel       label of the chip (default: title)
 *       schdefinition  schema-specific precision (example used in the schema)
 *       schoverlay     key of the drawing to highlight in the HTML
 *       schrelated     list of "[[Note]]" for horizontal links ("See also")
 *
 * Errors stop the build (exit code 1, nothing is written). Warnings do not.
 */
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

// ---------------------------------------------------------------- options
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`Unexpected argument: ${a}`);
    const key = a.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) throw new Error(`Missing value for ${a}`);
    out[key] = val;
    i++;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const CONTENT_DIR = path.resolve(args.content ?? "content/glossary");
const ROOT_DIR = path.resolve(args.root ?? "content");
const BIB_FILE = path.resolve(args.bib ?? "bibliography.bib");
const OUT_DIR = path.resolve(args.out ?? "quartz/static/schemas");
const CONFIG_FILE = path.resolve(args.config ?? "schemas.config.json");

const errors = [];
const warnings = [];
const rel = (f) => path.relative(process.cwd(), f) || f;
const report = (list, level, where, msg) => list.push(`${level.padEnd(7)} ${where}: ${msg}`);
const fail = (where, msg) => report(errors, "ERROR", where, msg);
const warn = (where, msg) => report(warnings, "WARNING", where, msg);

let config = { pages: {} };
if (fs.existsSync(CONFIG_FILE)) {
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch (e) {
    fail(rel(CONFIG_FILE), `invalid JSON: ${e.message}`);
  }
} else if (args.config) {
  fail(rel(CONFIG_FILE), "configuration file not found");
}
if (!config || typeof config !== "object") config = {};
if (!config.pages || typeof config.pages !== "object") config.pages = {};

// ---------------------------------------------------------------- BibTeX
const MONTHS = {
  jan: "January", feb: "February", mar: "March", apr: "April", may: "May", jun: "June",
  jul: "July", aug: "August", sep: "September", oct: "October", nov: "November", dec: "December",
};

const COMBINING = { "'": "́", "`": "̀", "^": "̂", '"': "̈", "~": "̃", "=": "̄", ".": "̇" };
const COMBINING_LETTER = { c: "̧", v: "̌", u: "̆", H: "̋", r: "̊", k: "̨" };
const SPECIAL_LETTERS = { ss: "ß", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", aa: "å", AA: "Å", o: "ø", O: "Ø", l: "ł", L: "Ł" };

/** Turns a BibTeX field value into plain text (common LaTeX accents and commands only). */
function cleanTex(value) {
  let s = String(value);
  s = s.replace(/\\(['`^"~=.])\s*(?:\{\s*(\\i|[A-Za-z])\s*\}|(\\i|[A-Za-z]))/g, (_, accent, a, b) => {
    const letter = a ?? b;
    return ((letter === "\\i" ? "i" : letter) + COMBINING[accent]).normalize("NFC");
  });
  s = s.replace(/\\([cvuHrk])(?:\s+|\{)\s*([A-Za-z])\s*\}?/g, (_, cmd, letter) =>
    (letter + COMBINING_LETTER[cmd]).normalize("NFC"));
  s = s.replace(/\\(ss|ae|AE|oe|OE|aa|AA|o|O|l|L)(?![A-Za-z])\s*/g, (_, l) => SPECIAL_LETTERS[l]);
  s = s.replace(/\\([&%_$#])/g, "$1");
  s = s.replace(/---/g, "—").replace(/--/g, "–");
  s = s.replace(/\\[A-Za-z]+\*?/g, ""); // drop remaining commands, keep their arguments
  s = s.replace(/[{}]/g, "").replace(/~/g, " ").replace(/\\/g, "");
  return s.replace(/\s+/g, " ").trim();
}

/** For urls and DOIs: only remove braces and escapes. */
function cleanVerbatim(value) {
  return String(value).replace(/\\([&%_$#])/g, "$1").replace(/[{}]/g, "").trim();
}

/** Minimal BibTeX parser: entries, @string macros, concatenation with #, nested braces. */
function parseBibtex(src, where) {
  const entries = new Map();
  const strings = new Map(Object.entries(MONTHS));
  const n = src.length;
  let i = 0;

  const skipWs = () => { while (i < n && /\s/.test(src[i])) i++; };

  function readBraced() {
    let depth = 0;
    const start = i + 1;
    for (; i < n; i++) {
      const c = src[i];
      if (c === "\\") { i++; continue; }
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) { const out = src.slice(start, i); i++; return out; }
      }
    }
    throw new Error("unterminated {…} value");
  }

  function readQuoted() {
    let depth = 0;
    const start = ++i;
    for (; i < n; i++) {
      const c = src[i];
      if (c === "\\") { i++; continue; }
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === '"' && depth === 0) { const out = src.slice(start, i); i++; return out; }
    }
    throw new Error('unterminated "…" value');
  }

  function readValue() {
    const parts = [];
    for (;;) {
      skipWs();
      const c = src[i];
      if (c === "{") parts.push(readBraced());
      else if (c === '"') parts.push(readQuoted());
      else {
        const re = /[A-Za-z0-9_:.+-]+/y;
        re.lastIndex = i;
        const m = re.exec(src);
        if (!m) throw new Error(`unexpected character "${c ?? "end of file"}"`);
        i += m[0].length;
        parts.push(/^\d+$/.test(m[0]) ? m[0] : strings.get(m[0].toLowerCase()) ?? "");
      }
      skipWs();
      if (src[i] === "#") { i++; continue; }
      return parts.join("");
    }
  }

  try {
    while (i < n) {
      const at = src.indexOf("@", i);
      if (at === -1) break;
      i = at + 1;
      const typeMatch = /[A-Za-z]+/y;
      typeMatch.lastIndex = i;
      const tm = typeMatch.exec(src);
      if (!tm) continue;
      const type = tm[0].toLowerCase();
      i += tm[0].length;
      skipWs();
      const open = src[i];
      if (open !== "{" && open !== "(") continue;
      const close = open === "{" ? "}" : ")";

      if (type === "comment" || type === "preamble") {
        if (open === "{") readBraced();
        else { const end = src.indexOf(")", i); i = end === -1 ? n : end + 1; }
        continue;
      }
      i++; // after the opening delimiter
      skipWs();

      if (type === "string") {
        const nameRe = /[A-Za-z0-9_-]+/y;
        nameRe.lastIndex = i;
        const nm = nameRe.exec(src);
        if (!nm) throw new Error("malformed @string");
        i += nm[0].length;
        skipWs();
        if (src[i] !== "=") throw new Error("malformed @string");
        i++;
        strings.set(nm[0].toLowerCase(), readValue());
        skipWs();
        if (src[i] === close) i++;
        continue;
      }

      const keyRe = /[^\s,{}()]+/y;
      keyRe.lastIndex = i;
      const km = keyRe.exec(src);
      if (!km) throw new Error("entry without a key");
      const key = km[0];
      i += km[0].length;
      const fields = {};
      for (;;) {
        skipWs();
        if (src[i] === ",") { i++; continue; }
        if (src[i] === close) { i++; break; }
        if (i >= n) throw new Error(`entry "${key}" is not closed`);
        const fRe = /[A-Za-z0-9_-]+/y;
        fRe.lastIndex = i;
        const fm = fRe.exec(src);
        if (!fm) throw new Error(`entry "${key}": unexpected character "${src[i]}"`);
        i += fm[0].length;
        skipWs();
        if (src[i] !== "=") throw new Error(`entry "${key}": expected "=" after "${fm[0]}"`);
        i++;
        fields[fm[0].toLowerCase()] = readValue();
      }
      if (entries.has(key)) warn(where, `duplicate BibTeX key "${key}" (the first one is kept)`);
      else entries.set(key, { key, type, fields });
    }
  } catch (e) {
    fail(where, `BibTeX syntax problem near character ${i}: ${e.message}`);
  }
  return entries;
}

/** Splits an author list on " and " at brace depth 0. */
function splitNames(raw) {
  const out = [];
  let depth = 0, cur = "";
  const words = raw.split(/(\s+)/);
  for (const w of words) {
    if (depth === 0 && w.toLowerCase() === "and") { out.push(cur.trim()); cur = ""; continue; }
    for (const c of w) { if (c === "{") depth++; else if (c === "}") depth--; }
    cur += w;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function parseName(raw) {
  const t = raw.trim();
  if (/^\{[^]*\}$/.test(t) && !/\}[^]*\{/.test(t.slice(1, -1))) return { literal: cleanTex(t) };
  if (t.includes(",")) {
    const parts = t.split(",").map((p) => p.trim());
    return { last: cleanTex(parts[0]), first: cleanTex(parts[parts.length - 1] ?? "") };
  }
  const tokens = t.split(/\s+/);
  if (tokens.length === 1) return { last: cleanTex(tokens[0]), first: "" };
  let lastStart = tokens.length - 1;
  while (lastStart > 1 && /^[a-z]/.test(tokens[lastStart - 1])) lastStart--; // von, de, van…
  return { last: cleanTex(tokens.slice(lastStart).join(" ")), first: cleanTex(tokens.slice(0, lastStart).join(" ")) };
}

function namesOf(entry, field) {
  const raw = entry.fields[field];
  return raw ? splitNames(raw).map(parseName).filter((n) => n.literal || n.last) : [];
}

const initials = (first) =>
  first.split(/\s+/).filter(Boolean)
    .map((p) => p.split("-").filter(Boolean).map((x) => x[0].toUpperCase() + ".").join("-")).join(" ");

const familyName = (n) => n.literal ?? n.last;
const fullName = (n) => (n.literal ? n.literal : n.first ? `${n.last}, ${initials(n.first)}` : n.last);

function joinNames(list) {
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} & ${list[1]}`;
  return `${list.slice(0, -1).join(", ")}, & ${list[list.length - 1]}`;
}

function yearOf(entry) {
  const y = entry.fields.year ?? entry.fields.date ?? "";
  const m = /\d{4}/.exec(y);
  return m ? m[0] : "n.d.";
}

const ordinal = (k) => `${k}${k % 100 >= 11 && k % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][k % 10 > 3 ? 0 : k % 10]}`;
const endSentence = (s) => (/[.?!]$/.test(s) ? s : `${s}.`);

/** In-text label: "Abraham et al., 1988", "Keeler, 2010", "Fisher & Loftus, 1990". */
function shortCitation(entry) {
  let who = namesOf(entry, "author");
  if (!who.length) who = namesOf(entry, "editor");
  let label;
  if (!who.length) label = cleanTex(entry.fields.title ?? entry.key).split(/\s+/).slice(0, 3).join(" ");
  else if (who.length === 1) label = familyName(who[0]);
  else if (who.length === 2) label = `${familyName(who[0])} & ${familyName(who[1])}`;
  else label = `${familyName(who[0])} et al.`;
  return `${label}, ${yearOf(entry)}`;
}

/** Reference list entry, APA-like, plain text. */
function fullReference(entry) {
  const f = entry.fields;
  const authors = namesOf(entry, "author");
  const editors = namesOf(entry, "editor");
  let who = "";
  const fmt = (list) => {
    const names = list.map(fullName);
    return names.length > 20 ? `${names.slice(0, 19).join(", ")}, … ${names[names.length - 1]}` : joinNames(names);
  };
  if (authors.length) who = fmt(authors);
  else if (editors.length) who = `${fmt(editors)} (${editors.length > 1 ? "Eds." : "Ed."})`;

  let s = who ? `${who} (${yearOf(entry)}). ` : `(${yearOf(entry)}). `;
  const title = f.title ? cleanTex(f.title) : "";
  const container = f.journal ?? f.journaltitle ?? f.booktitle;

  if (container) {
    s += title ? `${endSentence(title)} ` : "";
    let c = cleanTex(container);
    if (f.volume) c += `, ${cleanTex(f.volume)}`;
    if (f.number) c += `(${cleanTex(f.number)})`;
    if (f.pages) c += `, ${cleanTex(f.pages)}`;
    s += `${endSentence(c)}`;
    if (!f.journal && !f.journaltitle && f.publisher) s += ` ${endSentence(cleanTex(f.publisher))}`;
  } else {
    let t = title;
    if (f.edition) {
      const e = cleanTex(f.edition);
      t += ` (${/^\d+$/.test(e) ? ordinal(Number(e)) : e} ed.)`;
    }
    s += t ? `${endSentence(t)}` : "";
    const pub = f.publisher ?? f.institution ?? f.school ?? f.howpublished;
    if (pub) s += ` ${endSentence(cleanTex(pub))}`;
  }
  return s.replace(/\s+/g, " ").trim();
}

function referenceUrl(entry) {
  const f = entry.fields;
  if (f.doi) return `https://doi.org/${cleanVerbatim(f.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")}`;
  if (f.url) return cleanVerbatim(f.url);
  return undefined;
}

// ---------------------------------------------------------------- notes
function listMarkdown(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listMarkdown(p));
    else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) out.push(p);
  }
  return out.sort();
}

function splitFrontmatter(src, where) {
  const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return {};
  try {
    const data = YAML.parse(m[1]);
    return data && typeof data === "object" ? data : {};
  } catch (e) {
    fail(where, `invalid YAML frontmatter: ${e.message.split("\n")[0]}`);
    return {};
  }
}

/** Same rules as Quartz's slugs for file paths (spaces → "-", "&" → "-and-", …). */
function quartzSlug(relPathNoExt) {
  return relPathNoExt
    .split("/")
    .map((seg) => seg.replace(/\s/g, "-").replace(/&/g, "-and-").replace(/%/g, "-percent").replace(/\?/g, "").replace(/#/g, ""))
    .join("/")
    .replace(/\/$/, "");
}

const idOf = (base) =>
  base.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "term";

/** Accepts "[[Note]]", "[[Note|alias]]", a bare name, or what YAML makes of an unquoted [[Note]]. */
function linkTargets(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v.flatMap(linkTargets);
  if (typeof v !== "string") return [String(v)];
  const out = [];
  const re = /\[\[([^\]]+)\]\]/g;
  let m;
  while ((m = re.exec(v))) out.push(m[1].split("|")[0]);
  return out.length ? out : [v.trim()].filter(Boolean);
}

function normalizeTags(v) {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,]+/) : [];
  return list.map((t) => String(t).trim().replace(/^#/, "").toLowerCase()).filter(Boolean);
}

const lookupKey = (target) =>
  target.split("#")[0].split("^")[0].split("/").pop().replace(/\.md$/i, "").trim().toLowerCase();

// ---------------------------------------------------------------- main
if (!fs.existsSync(CONTENT_DIR)) { console.error(`Content folder not found: ${rel(CONTENT_DIR)}`); process.exit(1); }
if (!fs.existsSync(BIB_FILE)) { console.error(`Bibliography not found: ${rel(BIB_FILE)}`); process.exit(1); }

const bib = parseBibtex(fs.readFileSync(BIB_FILE, "utf8"), rel(BIB_FILE));

const notes = [];
const lookup = new Map();
for (const file of listMarkdown(CONTENT_DIR)) {
  const where = rel(file);
  const data = splitFrontmatter(fs.readFileSync(file, "utf8"), where);
  const base = path.basename(file, path.extname(file));
  let relPath = path.relative(ROOT_DIR, file).split(path.sep).join("/");
  if (relPath.startsWith("..")) relPath = path.relative(CONTENT_DIR, file).split(path.sep).join("/");
  const note = {
    file, where, data, base,
    id: idOf(base),
    title: typeof data.title === "string" && data.title.trim() ? data.title.trim() : base,
    slug: quartzSlug(relPath.replace(/\.md$/i, "")),
    relNoExt: relPath.replace(/\.md$/i, ""),
    tags: normalizeTags(data.tags),
  };
  notes.push(note);
  const names = new Set([base, note.title, ...(Array.isArray(data.aliases) ? data.aliases : data.aliases ? [data.aliases] : [])].map(String));
  for (const nm of names) {
    const k = lookupKey(String(nm));
    if (lookup.has(k) && lookup.get(k) !== note) warn(where, `"${nm}" is also the name of ${lookup.get(k).where}; [[${nm}]] points to the latter`);
    else lookup.set(k, note);
  }
}

const nameCount = new Map();
for (const n of notes) nameCount.set(n.base.toLowerCase(), (nameCount.get(n.base.toLowerCase()) ?? 0) + 1);

// Which notes belong to which schema
const schemas = new Map(); // schname -> Map(note -> entry)
for (const note of notes) {
  let list = note.data.schemas;
  if (list == null) continue;
  if (!Array.isArray(list)) list = [list];
  const seen = new Set();
  list.forEach((entry, i) => {
    if (!entry || typeof entry !== "object" || typeof entry.schname !== "string" || !entry.schname.trim()) {
      fail(note.where, `schemas[${i}] needs a "schname"`);
      return;
    }
    const name = entry.schname.trim();
    if (seen.has(name)) { fail(note.where, `schema "${name}" is listed twice`); return; }
    seen.add(name);
    if (!schemas.has(name)) schemas.set(name, new Map());
    schemas.get(name).set(note, entry);
  });
}

// Duplicate ids inside a schema would break the links
for (const [name, members] of schemas) {
  const ids = new Map();
  for (const note of members.keys()) {
    if (ids.has(note.id)) fail(note.where, `[${name}] same term id "${note.id}" as ${ids.get(note.id)}`);
    else ids.set(note.id, note.where);
  }
}

const used = (name) => `[${name}]`;
const outputs = [];

for (const [schname, members] of schemas) {
  const htmlFile = path.join(OUT_DIR, `${schname}.html`);
  if (!fs.existsSync(htmlFile)) fail(rel(OUT_DIR), `schema "${schname}" is used by notes but ${schname}.html does not exist there`);

  const cited = new Set();
  const terms = new Map(); // note -> term

  const resolveOne = (note, what, target) => {
    const found = lookup.get(lookupKey(target));
    if (!found) { fail(note.where, `${used(schname)} ${what}: no note called "${target}"`); return undefined; }
    if (!members.has(found)) { fail(note.where, `${used(schname)} ${what}: "${found.title}" is not part of this schema (no "schname: ${schname}" in its schemas)`); return undefined; }
    return found;
  };

  /** Converts [@keys], [[wikilinks]] and [text](url) into the tokens understood by the HTML. */
  function processText(raw, note, what) {
    if (raw == null) return undefined;
    if (typeof raw !== "string") { fail(note.where, `${used(schname)} ${what} must be text`); return undefined; }
    let text = raw.replace(/\s*\n\s*/g, " ").trim();
    if (!text) return undefined;

    text = text.replace(/\[(@[^\]]*)\]/g, (whole, inner) => {
      const keys = [];
      for (const part of inner.split(";")) {
        const m = /^\s*@([\w][\w:.#$%&\-+?<>~/]*)/.exec(part);
        if (!m) { warn(note.where, `${used(schname)} ${what}: cannot read citation "${whole}"`); return whole; }
        if (!bib.has(m[1])) fail(note.where, `${used(schname)} ${what}: unknown citation key "${m[1]}" (not in ${rel(BIB_FILE)})`);
        else { keys.push(m[1]); cited.add(m[1]); }
      }
      return keys.length ? `{{cite:${keys.join(",")}}}` : "";
    });

    text = text.replace(/\[\[([^\]]+)\]\]/g, (whole, inner) => {
      const bar = inner.indexOf("|");
      const target = bar === -1 ? inner : inner.slice(0, bar);
      const shownRaw = bar === -1 ? target.split("#")[0].split("/").pop() : inner.slice(bar + 1);
      const shown = shownRaw.trim().replace(/[{}|]/g, "");
      const found = lookup.get(lookupKey(target));
      if (!found) { warn(note.where, `${used(schname)} ${what}: no note called "${target.trim()}", written as plain text`); return shown; }
      if (members.has(found)) return `{{${found.id}|${shown}}}`;
      return `{{url:${found.slug}|${shown}}}`;
    });

    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => `{{url:${url.replace(/[{}|]/g, "")}|${label.replace(/[{}|]/g, "")}}}`);
    return text;
  }

  for (const [note, entry] of members) {
    const parents = linkTargets(entry.schparent);
    if (parents.length > 1) fail(note.where, `${used(schname)} schparent: only one parent is allowed`);
    const parentNote = parents.length ? resolveOne(note, "schparent", parents[0]) : undefined;
    if (parentNote === note) fail(note.where, `${used(schname)} schparent: a note cannot be its own parent`);

    let order;
    if (entry.schorder != null) {
      order = Number(entry.schorder);
      if (!Number.isFinite(order)) { warn(note.where, `${used(schname)} schorder "${entry.schorder}" is not a number, ignored`); order = undefined; }
    }

    if (note.data.definition == null) warn(note.where, `${used(schname)} no "definition" in the frontmatter`);

    terms.set(note, {
      id: note.id,
      label: typeof entry.schlabel === "string" && entry.schlabel.trim() ? entry.schlabel.trim() : note.title,
      title: note.title,
      slug: note.slug,
      parentNote: parentNote && parentNote !== note ? parentNote : undefined,
      group: typeof entry.schgroup === "string" ? entry.schgroup.trim() : undefined,
      order,
      overlay: typeof entry.schoverlay === "string" && entry.schoverlay.trim() ? entry.schoverlay.trim() : undefined,
      definition: processText(note.data.definition, note, "definition"),
      specifics: processText(entry.schdefinition, note, "schdefinition"),
      relatedNotes: linkTargets(entry.schrelated).map((t) => resolveOne(note, "schrelated", t)).filter(Boolean),
    });
  }

  // Cycles in the hierarchy
  const reported = new Set();
  for (const [note, term] of terms) {
    const seen = new Set([note]);
    for (let cur = term.parentNote; cur; cur = terms.get(cur)?.parentNote) {
      if (seen.has(cur)) {
        if (!reported.has(cur)) { fail(cur.where, `${used(schname)} the hierarchy loops back to this note`); seen.forEach((x) => reported.add(x)); }
        break;
      }
      seen.add(cur);
    }
  }

  // "See also" links are made reciprocal
  const related = new Map([...terms.keys()].map((n) => [n, new Set()]));
  for (const [note, term] of terms) {
    for (const other of term.relatedNotes) { related.get(note).add(other); related.get(other)?.add(note); }
  }

  const rank = (t) => (t.order ?? Infinity);
  const byOrder = (a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title) || 0;
  const sorted = [...terms.values()].sort((a, b) => (rank(a) === rank(b) ? a.title.localeCompare(b.title) : rank(a) < rank(b) ? -1 : 1));
  const noteOfId = new Map([...terms].map(([n, t]) => [t.id, n]));

  const jsonTerms = sorted.map((t) => {
    const note = noteOfId.get(t.id);
    const out = { id: t.id, label: t.label, title: t.title, slug: t.slug };
    if (t.parentNote) out.parent = t.parentNote.id;
    else out.group = t.group || "Other";
    if (t.order !== undefined) out.order = t.order;
    if (t.overlay) out.overlay = t.overlay;
    if (t.definition) out.definition = t.definition;
    if (t.specifics) out.specifics = t.specifics;
    const rel2 = [...related.get(note)].map((n) => terms.get(n)).sort(byOrder).map((x) => x.id);
    if (rel2.length) out.related = rel2;
    return out;
  });

  // Chip groups, ordered by the smallest schorder among their root terms
  const groupRank = new Map();
  for (const t of jsonTerms) {
    if (t.parent) continue;
    const r = t.order ?? Infinity;
    groupRank.set(t.group, Math.min(groupRank.get(t.group) ?? Infinity, r));
  }
  const groups = [...groupRank].sort((a, b) => (a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1] < b[1] ? -1 : 1)).map(([name]) => ({ name }));

  const bibliography = {};
  for (const key of [...cited].sort()) {
    const e = bib.get(key);
    const url = referenceUrl(e);
    bibliography[key] = { short: shortCitation(e), full: fullReference(e), ...(url ? { url } : {}) };
  }

  outputs.push({
    schname,
    file: path.join(OUT_DIR, `${schname}.json`),
    count: jsonTerms.length,
    json: { schema: schname, groups, terms: jsonTerms, bibliography },
    groups,
    memberNotes: new Set(members.keys()),
    pageEntries: sorted.map((t) => ({ note: noteOfId.get(t.id), term: t })),
  });
}

// ---------------------------------------------------------------- generated pages
const PAGE_MARKER = "<!-- Generated by scripts/build-schemas.mjs. Do not edit: changes are overwritten. -->";

function renderPage(cfg, out) {
  const file = path.resolve(cfg.file);
  const title = typeof cfg.title === "string" && cfg.title.trim() ? cfg.title.trim() : path.basename(file, path.extname(file));
  const link = (note) => {
    const dup = (nameCount.get(note.base.toLowerCase()) ?? 0) > 1;
    const target = dup ? note.relNoExt : note.base;
    return note.title !== target ? `[[${target}|${note.title}]]` : `[[${target}]]`;
  };

  const kidsOf = new Map();
  const rootsOf = new Map();
  for (const e of out.pageEntries) {
    if (e.term.parentNote) {
      if (!kidsOf.has(e.term.parentNote)) kidsOf.set(e.term.parentNote, []);
      kidsOf.get(e.term.parentNote).push(e);
    } else {
      const g = e.term.group || "Other";
      if (!rootsOf.has(g)) rootsOf.set(g, []);
      rootsOf.get(g).push(e);
    }
  }
  const lines = [];
  const walk = (e, depth) => {
    lines.push(`${"  ".repeat(depth)}- ${link(e.note)}`);
    for (const k of kidsOf.get(e.note) ?? []) walk(k, depth + 1);
  };
  for (const g of out.groups) {
    lines.push(`## ${g.name}`, "");
    for (const e of rootsOf.get(g.name) ?? []) walk(e, 0);
    lines.push("");
  }

  let extra = [];
  if (cfg.tag) {
    const tag = String(cfg.tag).replace(/^#/, "").toLowerCase();
    extra = notes
      .filter((n) => n.file !== file && !out.memberNotes.has(n) && n.tags.some((t) => t === tag || t.startsWith(`${tag}/`)))
      .sort((a, b) => a.title.localeCompare(b.title));
    if (extra.length) {
      lines.push("## Not in the schema yet", "");
      for (const n of extra) lines.push(`- ${link(n)}`);
      lines.push("");
    }
  }

  const head = ["---", `title: ${JSON.stringify(title)}`, "---", "", PAGE_MARKER, ""];
  if (typeof cfg.intro === "string" && cfg.intro.trim()) head.push(cfg.intro.trim(), "");
  const text = head.concat(lines).join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  return { file, text, count: out.pageEntries.length + extra.length };
}

const pageWrites = [];
for (const [schname, cfg] of Object.entries(config.pages)) {
  const where = `${rel(CONFIG_FILE)} pages.${schname}`;
  const out = outputs.find((o) => o.schname === schname);
  if (!out) { fail(where, `no note belongs to a schema called "${schname}"`); continue; }
  if (!cfg || typeof cfg.file !== "string" || !cfg.file.trim()) { fail(where, `"file" is required`); continue; }
  const page = renderPage(cfg, out);
  const clash = path.join(path.dirname(page.file), `${path.basename(page.file, path.extname(page.file))}.base`);
  if (fs.existsSync(clash)) fail(where, `${rel(clash)} would have the same address as ${rel(page.file)}: delete or rename it`);
  if (fs.existsSync(page.file) && !fs.readFileSync(page.file, "utf8").includes(PAGE_MARKER)) {
    fail(where, `${rel(page.file)} exists and was not generated by this script: refusing to overwrite it`);
  }
  pageWrites.push(page);
}

// ---------------------------------------------------------------- output
for (const w of warnings) console.warn(w);
if (errors.length) {
  for (const e of errors) console.error(e);
  console.error(`\n${errors.length} error(s), ${warnings.length} warning(s). Nothing was written.`);
  process.exit(1);
}
if (!outputs.length) console.warn("No note has a `schemas` property: nothing to build.");
fs.mkdirSync(OUT_DIR, { recursive: true });
for (const o of outputs) {
  fs.writeFileSync(o.file, JSON.stringify(o.json, null, 2) + "\n", "utf8");
  console.log(`${path.basename(o.file, ".json")}: ${o.count} terms -> ${rel(o.file)}`);
}
for (const pg of pageWrites) {
  const before = fs.existsSync(pg.file) ? fs.readFileSync(pg.file, "utf8") : null;
  fs.mkdirSync(path.dirname(pg.file), { recursive: true });
  if (before !== pg.text) fs.writeFileSync(pg.file, pg.text, "utf8");
  console.log(`page: ${pg.count} notes -> ${rel(pg.file)}${before === pg.text ? " (unchanged)" : ""}`);
}
if (warnings.length) console.log(`${warnings.length} warning(s).`);
