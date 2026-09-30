// builds docs/Game_Server_Setup_and_WebRTC.docx from docs/SETUP.md + docs/WEBRTC_TRANSPORT.md
// (a small markdown subset: headings, paragraphs, lists, tables, code blocks, notes)
//
// edit the two markdown files, then rebuild. needs the `docx` npm package, which is not a repo
// dependency (the repo only uses pnpm workspaces), so install it somewhere else:
//   (cd /tmp/docx-build && npm init -y && npm i docx@9)
//   NODE_PATH=/tmp/docx-build/node_modules node docs/tools/build-guide-docx.cjs
const fs = require("fs");
const path = require("path");
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType,
  ShadingType, BorderStyle, TableOfContents, PageBreak, AlignmentType, LevelFormat, Footer, PageNumber,
} = require("docx");

const REPO = path.resolve(__dirname, "../..");
const OUT = process.argv[2] ?? path.join(REPO, "docs/Game_Server_Setup_and_WebRTC.docx");
// the arrow glyph is missing in common fonts: plain ascii instead
const clean = (s) => s.replace(/\s?↔\s?/g, " <-> ");
const setup = clean(fs.readFileSync(path.join(REPO, "docs/SETUP.md"), "utf8"));
const appendix = clean(fs.readFileSync(path.join(REPO, "docs/WEBRTC_TRANSPORT.md"), "utf8"))
  .replace(/^# .*/, "# Appendix A: the WebRTC transport in detail");
const shellAppendix = clean(fs.readFileSync(path.join(REPO, "docs/SHELL_HOST.md"), "utf8"))
  .replace(/^# .*/, "# Appendix B: the shell host (games in an iframe)");

const PAGE_W = 11906, MARGIN = 1000, CONTENT_W = PAGE_W - 2 * MARGIN; // A4
const FONT = "Calibri", MONO = "Consolas";
const C = { accent: "2F4A8A", code: "F3F4F6", codeBorder: "D9DCE1", head: "E8ECF5", note: "FFF6E0", noteBorder: "E0B04C", muted: "666666" };

// ---------- inline: **bold**, `code`, *italic* ----------
function runs(text, base = {}) {
  const out = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(new TextRun({ text: text.slice(last, m.index), ...base }));
    const t = m[0];
    if (t.startsWith("**")) out.push(...runs(t.slice(2, -2), { ...base, bold: true }));
    else if (t.startsWith("`")) out.push(new TextRun({ text: t.slice(1, -1), ...base, font: MONO, size: 18, color: "1F3A68" }));
    else out.push(new TextRun({ text: t.slice(1, -1), ...base, italics: true }));
    last = m.index + t.length;
  }
  if (last < text.length) out.push(new TextRun({ text: text.slice(last), ...base }));
  return out;
}

// ---------- blocks ----------
let listInstance = 0;
function codeBlock(lines, indent = 0) {
  const longest = Math.max(...lines.map((l) => l.length));
  const size = longest > 104 ? 13 : longest > 92 ? 14 : 16;
  return lines.map((line, i) =>
    new Paragraph({
      spacing: { before: i === 0 ? 80 : 0, after: i === lines.length - 1 ? 120 : 0, line: 240 },
      indent: { left: indent },
      shading: { type: ShadingType.CLEAR, fill: C.code, color: "auto" },
      border: {
        left: { style: BorderStyle.SINGLE, size: 6, color: C.codeBorder, space: 4 },
        ...(i === 0 ? { top: { style: BorderStyle.SINGLE, size: 4, color: C.codeBorder, space: 2 } } : {}),
        ...(i === lines.length - 1 ? { bottom: { style: BorderStyle.SINGLE, size: 4, color: C.codeBorder, space: 2 } } : {}),
      },
      children: [new TextRun({ text: line.length ? line : " ", font: MONO, size })],
    }),
  );
}

function table(rows) {
  const cells = rows.map((r) => r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
  const [header, , ...body] = cells;
  const n = header.length;
  // column widths: every column fits its longest word, the rest is shared by content length
  const content = cells.filter((_, k) => k !== 1);
  const plain = (t) => (t ?? "").replace(/[*`]/g, "");
  const CHAR = 105, PAD = 260; // dxa per character at 9pt, cell margins
  const minW = header.map((_, i) => Math.max(...content.map((r) => Math.max(...plain(r[i]).split(/\s+/).map((w) => w.length)))) * CHAR + PAD);
  const extra = header.map((_, i) => Math.max(1, Math.min(Math.max(...content.map((r) => plain(r[i]).length)), 70) * CHAR + PAD - minW[i]));
  const free = Math.max(0, CONTENT_W - minW.reduce((a, b) => a + b, 0));
  const extraSum = extra.reduce((a, b) => a + b, 0);
  let widths = minW.map((m, i) => m + Math.floor((extra[i] / extraSum) * free));
  const sum = widths.reduce((a, b) => a + b, 0);
  if (sum > CONTENT_W) widths = widths.map((w) => Math.floor((w / sum) * CONTENT_W));
  widths[n - 1] += CONTENT_W - widths.reduce((a, b) => a + b, 0);
  const border = { style: BorderStyle.SINGLE, size: 4, color: "C9CED6" };
  const mk = (row, isHead) =>
    new TableRow({
      tableHeader: isHead,
      cantSplit: true,
      children: row.map((text, i) =>
        new TableCell({
          width: { size: widths[i], type: WidthType.DXA },
          shading: isHead ? { type: ShadingType.CLEAR, fill: C.head, color: "auto" } : undefined,
          margins: { top: 50, bottom: 50, left: 90, right: 90 },
          borders: { top: border, bottom: border, left: border, right: border },
          children: [new Paragraph({ spacing: { before: 0, after: 0 }, children: runs(text, { size: 18, ...(isHead ? { bold: true } : {}) }) })],
        }),
      ),
    });
  return [
    new Table({ width: { size: CONTENT_W, type: WidthType.DXA }, columnWidths: widths, rows: [mk(header, true), ...body.map((r) => mk(r, false))] }),
    new Paragraph({ spacing: { before: 0, after: 80 }, children: [] }),
  ];
}

function render(md, { h1, h2, h3, skipUntil }) {
  const lines = md.split("\n");
  const out = [];
  let i = 0;
  if (skipUntil) while (i < lines.length && !skipUntil.test(lines[i])) i++;
  let currentList = null; // { kind, instance }
  const endList = () => (currentList = null);

  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^(\s*)```/);
    if (fence) {
      const indent = fence[1].length;
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++].slice(indent));
      i++;
      out.push(...codeBlock(body, indent ? 720 : 0));
      if (!indent) endList();
      continue;
    }
    if (/^\|/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      out.push(...table(rows));
      endList();
      continue;
    }
    let m;
    if ((m = line.match(/^(#{1,3}) (.*)$/))) {
      const level = { 1: h1, 2: h2, 3: h3 }[m[1].length];
      if (level) out.push(new Paragraph({ heading: level, children: [new TextRun(m[2].replace(/`/g, ""))] }));
      endList();
      i++;
      continue;
    }
    if (/^---\s*$/.test(line)) { i++; endList(); continue; }
    if ((m = line.match(/^> (.*)$/))) {
      out.push(new Paragraph({
        spacing: { before: 100, after: 140 },
        shading: { type: ShadingType.CLEAR, fill: C.note, color: "auto" },
        border: { left: { style: BorderStyle.SINGLE, size: 18, color: C.noteBorder, space: 6 } },
        children: runs(m[1]),
      }));
      i++;
      continue;
    }
    if ((m = line.match(/^(\s*)(- |\d+\. )(.*)$/))) {
      const nested = m[1].length > 0;
      const numbered = /\d/.test(m[2]);
      let text = m[3];
      i++;
      // continuation lines of this item (indented, not a new item / fence / table)
      while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*(- |\d+\. |```)/.test(lines[i])) text += " " + lines[i++].trim();
      if (!nested && (!currentList || currentList.kind !== (numbered ? "num" : "bul"))) {
        currentList = { kind: numbered ? "num" : "bul", instance: ++listInstance };
      }
      const numbering = nested
        ? { reference: "bullets", level: 1 }
        : numbered
          ? { reference: "steps", level: 0, instance: currentList.instance }
          : { reference: "bullets", level: 0 };
      out.push(new Paragraph({ numbering, spacing: { before: 20, after: 40 }, children: runs(text) }));
      continue;
    }
    if (!line.trim()) {
      // a blank line ends a list unless the next content is still part of it
      const next = lines.slice(i + 1).find((l) => l.trim());
      if (!next || !/^(\s+\S|\s*- |\s*\d+\. )/.test(next)) endList();
      i++;
      continue;
    }
    // paragraph: join following plain lines
    let text = line.trim();
    i++;
    while (i < lines.length && lines[i].trim() && !/^(\s*```|\||#|>|\s*- |\s*\d+\. |---)/.test(lines[i])) text += " " + lines[i++].trim();
    out.push(new Paragraph({ spacing: { before: 60, after: 100 }, children: runs(text) }));
    endList();
  }
  return out;
}

// ---------- document ----------
const titlePage = [
  new Paragraph({ spacing: { before: 2400, after: 120 }, children: [new TextRun({ text: "Game Server Pipeline", bold: true, size: 56, color: C.accent })] }),
  new Paragraph({ spacing: { after: 360 }, children: [new TextRun({ text: "Setup guide · WebSocket and WebRTC transports · Adding games", size: 30, color: "333333" })] }),
  new Paragraph({ spacing: { after: 600 }, children: [new TextRun({ text: "Repository: Game_Host_Monorepo · branch game-server-ws-pipeline · updated 29 September 2026", size: 20, color: C.muted })] }),
  ...[
    "Sections 1–8 set up and verify the whole platform on one machine: Docker, Redis, local Supabase, configuration, the game catalog, the three processes, and a full-stack smoke test.",
    "Section 9 explains the two realtime transports, how to switch between them, and which one fits which kind of game. Section 10 adds a turn-based or real-time game step by step, and section 11 shows the client SDK.",
    "Sections 12–16 cover tests, troubleshooting and known issues, production notes, STUN/TURN, and exactly how the local machine was set up. Appendix A is the detailed reference for the WebRTC transport. Appendix B is the shell host: how games run in an iframe and talk to the platform only through ConsoleSDK.",
    "Every command in this guide was run on this repository while writing it. The same content is in docs/SETUP.md, docs/WEBRTC_TRANSPORT.md and docs/SHELL_HOST.md; the file-by-file reference is docs/GAME_SERVER_PIPELINE.md, and the demo and tests are described in test/README.md.",
  ].map((t) => new Paragraph({ spacing: { after: 140 }, children: runs(t, { size: 22 }) })),
  new Paragraph({ children: [new PageBreak()] }),
  new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: "Contents", bold: true, size: 32, color: C.accent })] }),
  new TableOfContents("Contents", { hyperlink: true, headingStyleRange: "1-2" }),
  new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: "If the table of contents is empty, right-click it in Word and choose Update Field.", italics: true, size: 18, color: C.muted })] }),
  new Paragraph({ children: [new PageBreak()] }),
];

const body = [
  ...render(setup, { h1: null, h2: HeadingLevel.HEADING_1, h3: HeadingLevel.HEADING_2, skipUntil: /^## 1\./ }),
  new Paragraph({ children: [new PageBreak()] }),
  ...render(appendix, { h1: HeadingLevel.HEADING_1, h2: HeadingLevel.HEADING_2, h3: HeadingLevel.HEADING_3 }),
  new Paragraph({ children: [new PageBreak()] }),
  ...render(shellAppendix, { h1: HeadingLevel.HEADING_1, h2: HeadingLevel.HEADING_2, h3: HeadingLevel.HEADING_3 }),
];

const doc = new Document({
  creator: "Game_Host_Monorepo",
  title: "Game Server Pipeline: setup, transports and games",
  features: { updateFields: true },
  styles: {
    default: { document: { run: { font: FONT, size: 21 } } },
    paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { size: 32, bold: true, color: C.accent, font: FONT }, paragraph: { spacing: { before: 360, after: 140 }, outlineLevel: 0, keepNext: true } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { size: 26, bold: true, color: "243B6B", font: FONT }, paragraph: { spacing: { before: 260, after: 100 }, outlineLevel: 1, keepNext: true } },
      { id: "Heading3", name: "Heading 3", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { size: 23, bold: true, color: "333333", font: FONT }, paragraph: { spacing: { before: 200, after: 80 }, outlineLevel: 2, keepNext: true } },
    ],
  },
  numbering: {
    config: [
      { reference: "bullets", levels: [
        { level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 270 } } } },
        { level: 1, format: LevelFormat.BULLET, text: "–", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 1080, hanging: 270 } } } },
      ] },
      { reference: "steps", levels: [
        { level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 360 } } } },
      ] },
    ],
  },
  sections: [{
    properties: { page: { size: { width: PAGE_W, height: 16838 }, margin: { top: 1100, bottom: 1100, left: MARGIN, right: MARGIN } } },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [
      new TextRun({ text: "Game Server Pipeline · ", size: 16, color: C.muted }),
      new TextRun({ children: [PageNumber.CURRENT], size: 16, color: C.muted }),
    ] })] }) },
    children: [...titlePage, ...body],
  }],
});

Packer.toBuffer(doc).then((buf) => {
  fs.writeFileSync(OUT, buf);
  console.log("written", OUT, buf.length, "bytes");
});
