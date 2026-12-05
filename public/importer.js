// Magnolia Margin manuscript importer: turns .docx, .pdf, .txt and .md files
// into editor HTML. Shared by the editor and the projects page.
//
// Only real chapter-level headings become <h1> (and so new sections in the
// editor): headings styled as headings in Word, Markdown "#" lines, and lines
// that clearly mark a chapter or part ("Chapter 3", "CHAPTER THREE: The Fall",
// "Part Two", "Prologue", a counting sequence of bare numbers…). Everything
// else stays a paragraph. Short bold lines, title-case sentences, centred
// text, all-caps shouting and numbered lists are never promoted on their own.

const SMALL_NUMBERS = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen";
const TENS = "twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety";
const ORDINALS = "first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|last|final";
const NUMBER = `(?:\\d{1,4}|[ivxlcdm]{1,8}|(?:${TENS})(?:[-\\s](?:one|two|three|four|five|six|seven|eight|nine))?|${SMALL_NUMBERS}|(?:one\\s)?hundred|${ORDINALS})`;
const TITLE_TAIL = "(?:\\s*(?:[:.\\-–—|]\\s*)?(\\S.{0,90}))?";
const CHAPTER_RE = new RegExp(`^(chapter|chap\\.|part|book|act|volume|vol\\.)\\s+${NUMBER}\\.?${TITLE_TAIL}$`, "i");
const STANDALONE_RE = new RegExp(`^(prologue|epilogue|interlude|introduction|foreword|preface|afterword|acknowledge?ments|author['’]?s note|a note from the author|dedication|appendix(?:\\s+[a-z0-9]{1,4})?)\\.?${TITLE_TAIL}$`, "i");
const BARE_NUMBER_RE = /^(\d{1,3}|[IVXLCDM]{1,7})\.?$/;
const PART_WORDS = /^(part|book|act|volume|vol\.)\b/i;

const ROMAN = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
function romanValue(text) {
  let total = 0;
  const upper = text.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    const value = ROMAN[upper[i]];
    const next = ROMAN[upper[i + 1]] || 0;
    if (!value) return NaN;
    total += value < next ? -value : value;
  }
  return total;
}
function numberValue(text) {
  return /^\d+$/.test(text) ? Number(text) : romanValue(text);
}

export function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[ch]);
}

const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();
const wordCount = (text) => (clean(text).match(/\S+/g) || []).length;

// "chapter" or "part" when a line clearly marks the start of one, else null.
export function chapterMarker(rawText) {
  const text = clean(rawText);
  if (!text || text.length > 100 || wordCount(text) > 14) return null;
  if (/^["“'‘(\[]/.test(text)) return null; // dialogue or an aside
  const match = text.match(CHAPTER_RE) || text.match(STANDALONE_RE);
  if (!match) return null;
  const tail = match[2] || "";
  if (tail) {
    // A title after the marker must read like a title, not carry on a sentence:
    // "Chapter 3: The Fall" yes, "Book one was the best of them." no.
    if (/^[a-z]/.test(tail)) return null;
    if (/[.,;]$/.test(tail) && !/\.\.\.$|…$/.test(tail)) return null;
  }
  return PART_WORDS.test(text) ? "part" : "chapter";
}

// A block is { tag, html, text, bold, size, styled }: tag "p" or "h1"…"h6";
// styled is true when the source document itself said "this is a heading".
function isSentenceLike(text) {
  const words = wordCount(text);
  return words > 16 || (words > 6 && /[.,;:]$/.test(clean(text)) && !/\.\.\.$|…$/.test(clean(text)));
}

// A heading that is really prose: a sentence, a line of dialogue, or a list
// item. Used to clean up headings in projects imported before the stricter
// detection existed.
export function headingLooksLikeProse(text) {
  const value = clean(text);
  if (!value) return true;
  if (chapterMarker(value)) return false;
  if (isSentenceLike(value)) return true;
  if (/^["“‘'«]/.test(value) && wordCount(value) > 1) return true;
  if (/^[-*•]\s/.test(value) || /^\d+[.)]\s+\S/.test(value)) return true;
  return wordCount(value) > 5 && /[.!?]["”’']?$/.test(value) && !/\.\.\.$|…$/.test(value) && /^[A-Z]/.test(value) && /\b(?:I|he|she|they|we|it|was|were|is|had|said)\b/.test(value);
}

function spacedOut(indexes, total, minimumGap) {
  if (indexes.length < 2) return false;
  for (let i = 1; i < indexes.length; i += 1) if (indexes[i] - indexes[i - 1] < minimumGap) return false;
  return indexes[0] < total;
}

// Decide which blocks are headings. Returns new block objects.
export function planHeadings(input) {
  const blocks = input.map((block) => ({ ...block, text: clean(block.text) }));

  // 1. Headings the document styled, unless they are plainly sentences
  //    (someone used a heading style for emphasis).
  for (const block of blocks) {
    if (/^h[1-6]$/.test(block.tag) && isSentenceLike(block.text)) block.tag = "p";
    if (/^h[1-6]$/.test(block.tag) && !block.text) block.tag = "p";
  }
  const styledH1 = blocks.filter((block) => block.tag === "h1").length;

  // 2. Clear chapter and part markers in ordinary paragraphs.
  const markers = [];
  blocks.forEach((block, index) => { if (block.tag === "p" && chapterMarker(block.text)) markers.push(index); });

  // Bare numbers ("1", "II.") count only as a sequence that counts up from 1,
  // so page numbers, years and list items stay text.
  const bare = [];
  blocks.forEach((block, index) => { if (block.tag === "p" && BARE_NUMBER_RE.test(block.text)) bare.push(index); });
  let bareChapters = [];
  if (bare.length >= 2) {
    const values = bare.map((index) => numberValue(blocks[index].text.replace(/\.$/, "")));
    let expected = 1;
    for (let i = 0; i < bare.length; i += 1) {
      if (values[i] === expected) { bareChapters.push(bare[i]); expected += 1; }
    }
    if (bareChapters.length < 2 || !spacedOut(bareChapters, blocks.length, 2)) bareChapters = [];
  }

  if (styledH1 < 2 && (markers.length || bareChapters.length)) {
    for (const index of [...markers, ...bareChapters]) blocks[index].tag = "h1";
    return blocks;
  }
  if (styledH1 >= 2 || blocks.some((block) => /^h[1-6]$/.test(block.tag))) return blocks;

  // 3. No styles and no markers: a consistent pattern of short bold lines (or,
  //    in PDFs, noticeably larger type) spread through the manuscript marks
  //    chapter titles. Needs several, each followed by real text.
  const looksLikeTitle = (block) => block.text && wordCount(block.text) <= 10 && !/[.,;:]$/.test(block.text) && !/^["“'‘]/.test(block.text);
  const sized = blocks.map((block, index) => ({ block, index })).filter(({ block }) => block.size >= 1.25 && looksLikeTitle(block));
  if (sized.length >= 2) {
    const sizes = [...new Set(sized.map(({ block }) => Math.round(block.size * 10) / 10))];
    const repeated = sizes.filter((size) => sized.filter(({ block }) => Math.round(block.size * 10) / 10 === size).length >= 2);
    if (repeated.length) {
      const chapterSize = Math.max(...repeated);
      const chosen = sized.filter(({ block }) => Math.round(block.size * 10) / 10 === chapterSize).map(({ index }) => index);
      if (spacedOut(chosen, blocks.length, 3)) {
        for (const index of chosen) blocks[index].tag = "h1";
        return blocks;
      }
    }
  }
  const bold = blocks.map((block, index) => ({ block, index })).filter(({ block }) => block.bold && looksLikeTitle(block)).map(({ index }) => index);
  if (bold.length >= 3 && spacedOut(bold, blocks.length, 6)) {
    for (const index of bold) blocks[index].tag = "h1";
  }
  return blocks;
}

// Scene-break lines: "* * *", "***", "#", "~ ~ ~", "- - -", "⁂", "• • •".
export const SCENE_BREAK_RE = /^(?:(?:\*\s*){3,}|#|(?:~\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|⁂|(?:[•·]\s*){3,}|(?:o\s+){2}o)$/;

export function blocksToHtml(blocks) {
  const html = blocks
    .filter((block) => block.tag === "hr" || (block.html ? clean(block.text) || /<br|<img/i.test(block.html) : clean(block.text)))
    .map((block) => {
      if (block.tag === "hr" || (!/^h/.test(block.tag) && SCENE_BREAK_RE.test(clean(block.text)))) return "<hr>";
      const tag = /^h[1-6]$/.test(block.tag) ? block.tag : "p";
      const inner = /^h/.test(tag) ? escapeHtml(clean(block.text)) : (block.html != null ? block.html : escapeHtml(block.text));
      return `<${tag}>${inner}</${tag}>`;
    })
    .join("");
  return html || "<p><br></p>";
}

// ------------------------------------------------------------------ text
// Plain text and Markdown. Paragraphs are separated by blank lines; files
// that put each paragraph on its own line (no blank lines) are read that way.
export function textToBlocks(raw) {
  const text = String(raw || "").replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "");
  const lines = text.split("\n");
  const blankLines = lines.filter((line) => !line.trim()).length;
  const filled = lines.length - blankLines;
  const onePerLine = filled > 3 && blankLines < filled / 8;
  const chunks = onePerLine ? lines.map((line) => [line]) : text.split(/\n\s*\n/).map((chunk) => chunk.split("\n"));
  const blocks = [];
  for (const chunk of chunks) {
    const chunkLines = chunk.map((line) => line.replace(/\s+$/, "")).filter((line) => line.trim());
    if (!chunkLines.length) continue;
    // Headings on their own line at the top of a chunk ("Chapter One" then
    // the first paragraph with only a single line break between them).
    while (chunkLines.length) {
      const first = chunkLines[0].trim();
      const markdown = first.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (markdown) {
        blocks.push({ tag: "h" + markdown[1].length, text: markdown[2], styled: true });
        chunkLines.shift();
        continue;
      }
      if (chunkLines.length > 1 && (chapterMarker(first) || BARE_NUMBER_RE.test(first))) {
        blocks.push({ tag: "p", text: first });
        chunkLines.shift();
        continue;
      }
      break;
    }
    if (!chunkLines.length) continue;
    const joined = chunkLines.map((line) => line.trim());
    blocks.push({ tag: "p", text: joined.join(" "), html: joined.map(escapeHtml).join("<br>") });
  }
  return blocks;
}

export function textToHtml(raw) {
  return blocksToHtml(planHeadings(textToBlocks(raw)));
}

// ------------------------------------------------------------------- PDF
// pages: [{ items: [{ str, x, y, size, hasEOL }] }] with y growing upwards
// (PDF coordinates). Lines are rebuilt from positions, paragraphs from line
// spacing and indentation, and running heads, footers and page numbers that
// repeat on every page are dropped.
export function pdfPagesToBlocks(pages) {
  const pageLines = pages.map((page) => {
    const items = (page.items || []).filter((item) => item.str && item.str.trim());
    const lines = [];
    for (const item of items) {
      const line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= Math.max(2, item.size * 0.35));
      if (line) { line.items.push(item); line.size = Math.max(line.size, item.size); }
      else lines.push({ y: item.y, size: item.size, items: [item] });
    }
    lines.sort((a, b) => b.y - a.y);
    return lines.map((line) => {
      line.items.sort((a, b) => a.x - b.x);
      let text = "";
      for (const item of line.items) text += (text && !/\s$/.test(text) && !/^\s/.test(item.str) ? " " : "") + item.str;
      return { y: line.y, x: line.items[0].x, size: line.size, text: clean(text) };
    }).filter((line) => line.text);
  });

  // Running heads and footers: the same text at the top or bottom of most pages.
  const edgeKey = (text) => clean(text).replace(/\d+/g, "#").toLowerCase();
  const edgeCounts = new Map();
  for (const lines of pageLines) {
    const edges = new Set([lines[0], lines[1], lines[lines.length - 1], lines[lines.length - 2]].filter(Boolean).map((line) => edgeKey(line.text)));
    for (const key of edges) edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
  }
  const repeated = (text) => pageLines.length >= 3 && (edgeCounts.get(edgeKey(text)) || 0) >= Math.max(3, pageLines.length * 0.5);
  for (const lines of pageLines) {
    for (const at of [0, lines.length - 1]) {
      const line = lines[at];
      if (line && (repeated(line.text) || (/^(page\s+)?\d{1,4}$/i.test(line.text) && pageLines.length > 1))) line.drop = true;
    }
    for (const line of lines) if (!line.drop && repeated(line.text) && (line === lines[1] || line === lines[lines.length - 2])) line.drop = true;
  }

  const all = pageLines.flatMap((lines, pageIndex) => lines.filter((line) => !line.drop).map((line) => ({ ...line, pageIndex })));
  if (!all.length) return [];
  // Body size: the type size that carries the most text.
  const weight = new Map();
  for (const line of all) {
    const size = Math.round(line.size * 2) / 2;
    weight.set(size, (weight.get(size) || 0) + line.text.length);
  }
  const body = [...weight.entries()].sort((a, b) => b[1] - a[1])[0][0] || 12;
  const xs = all.filter((line) => Math.abs(line.size - body) < 0.5).map((line) => line.x).sort((a, b) => a - b);
  const left = xs.length ? xs[Math.floor(xs.length * 0.1)] : 0;
  const gaps = [];
  for (let i = 1; i < all.length; i += 1) {
    if (all[i].pageIndex === all[i - 1].pageIndex) gaps.push(all[i - 1].y - all[i].y);
  }
  const sortedGaps = gaps.filter((gap) => gap > 0).sort((a, b) => a - b);
  const lineGap = sortedGaps[Math.floor(sortedGaps.length / 2)] || body * 1.2;

  const blocks = [];
  let current = null;
  const flush = () => { if (current) blocks.push(current); current = null; };
  all.forEach((line, i) => {
    const previous = all[i - 1];
    const big = line.size >= body * 1.2;
    const gap = previous && previous.pageIndex === line.pageIndex ? previous.y - line.y : null;
    const startsParagraph = !current || big || current.big ||
      (gap !== null && gap > lineGap * 1.45) ||
      (line.x > left + body * 0.9 && Math.abs(line.size - body) < 0.5) ||
      chapterMarker(line.text) || (previous && /[.!?”"’]$/.test(previous.text) && line.x > left + 4);
    if (startsParagraph) {
      flush();
      current = { tag: "p", text: line.text, size: line.size / body, big };
      return;
    }
    if (/[a-z]-$/.test(current.text) && /^[a-z]/.test(line.text)) current.text = current.text.slice(0, -1) + line.text;
    else current.text += " " + line.text;
  });
  flush();
  return blocks.map(({ big, ...block }) => block);
}

// ------------------------------------------------------------------ DOCX
// Word heading styles map to headings; the document title and subtitle stay
// text so they never split the manuscript.
const DOCX_STYLE_MAP = [
  "p[style-name='Title'] => p.mm-title:fresh",
  "p[style-name='Subtitle'] => p.mm-title:fresh",
  "p[style-name='Heading 1'] => h1:fresh",
  "p[style-name='Heading 2'] => h2:fresh",
  "p[style-name='Heading 3'] => h3:fresh",
  "p[style-name='Heading 4'] => h4:fresh",
  "p[style-name='Heading 5'] => h5:fresh",
  "p[style-name='Heading 6'] => h6:fresh",
  "p[style-name='Heading1'] => h1:fresh",
  "p[style-name='Heading2'] => h2:fresh",
  "p[style-name='Heading3'] => h3:fresh",
  "p[style-name='Chapter'] => h1:fresh",
  "p[style-name='Chapter Title'] => h1:fresh",
  "p[style-name='Chapter Heading'] => h1:fresh",
  "p[style-name='Section Heading'] => h2:fresh",
  "p[style-name='Section Title'] => h2:fresh",
  "p[style-name='Subheading'] => h3:fresh",
];

// Browser only: block list from HTML (mammoth output).
export function htmlToBlocks(html, doc = globalThis.document) {
  const template = doc.createElement("template");
  template.innerHTML = String(html || "");
  const blocks = [];
  const visit = (node) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) { blocks.push({ tag, text: child.textContent, styled: true }); continue; }
      if (tag === "hr") { blocks.push({ tag: "hr", text: "* * *" }); continue; }
      if (tag === "p") {
        const text = child.textContent;
        const strongText = Array.from(child.querySelectorAll("strong,b")).map((node) => node.textContent).join("");
        const isTitle = child.classList.contains("mm-title");
        child.removeAttribute("class");
        blocks.push({ tag: "p", text, html: isTitle ? `<strong>${child.innerHTML}</strong>` : child.innerHTML, bold: !isTitle && clean(strongText) === clean(text) && Boolean(clean(text)), title: isTitle });
        continue;
      }
      if (tag === "ul" || tag === "ol" || tag === "table" || tag === "blockquote") {
        // Lists and tables become plain paragraphs, one per item or row.
        const items = child.querySelectorAll(tag === "table" ? "tr" : "li");
        if (items.length) {
          items.forEach((item) => {
            const cells = tag === "table" ? Array.from(item.children).map((cell) => clean(cell.textContent)).join(" · ") : null;
            blocks.push({ tag: "p", text: cells || item.textContent, html: cells ? escapeHtml(cells) : item.innerHTML, list: true });
          });
        } else visit(child);
        continue;
      }
      visit(child);
    }
  };
  visit(template.content);
  // List items are never chapter markers ("1. Buy milk").
  return blocks.map((block) => block.list ? { ...block, list: undefined, bold: false } : block);
}

async function loadMammoth() {
  if (globalThis.mammoth) return globalThis.mammoth;
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/mammoth@1.13.0/mammoth.browser.min.js";
    script.onload = resolve;
    script.onerror = () => reject(new Error("The Word import engine could not be loaded. Check your connection and try again."));
    document.head.appendChild(script);
  });
  if (!globalThis.mammoth) throw new Error("The Word import engine could not be loaded.");
  return globalThis.mammoth;
}

export const ACCEPTED_FILES = ".docx,.pdf,.txt,.md,.markdown,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/pdf";
export const SUPPORTED_EXTENSIONS = /\.(docx|pdf|txt|md|markdown)$/i;

// Convert a File to editor HTML. Returns { html, title, chapters }.
export async function importFile(file) {
  const name = String(file && file.name || "");
  const title = (name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim() || "Imported manuscript").slice(0, 160);
  const lower = name.toLowerCase();
  let blocks;
  if (/\.(txt|md|markdown)$/.test(lower)) {
    blocks = textToBlocks(await file.text());
  } else if (lower.endsWith(".docx")) {
    const mammoth = await loadMammoth();
    const result = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() }, { includeDefaultStyleMap: true, styleMap: DOCX_STYLE_MAP });
    blocks = htmlToBlocks(result.value);
  } else if (lower.endsWith(".pdf")) {
    const pdfjs = await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@6.3.289/build/pdf.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.3.289/build/pdf.worker.mjs";
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      pages.push({
        items: content.items.filter((item) => typeof item.str === "string").map((item) => ({
          str: item.str,
          x: item.transform[4],
          y: item.transform[5],
          size: Math.abs(item.transform[3]) || Math.hypot(item.transform[2], item.transform[3]) || item.height || 12,
        })),
      });
    }
    blocks = pdfPagesToBlocks(pages);
    if (!blocks.length) throw new Error("No text was found in this PDF. Scanned PDFs need to be converted to text first.");
  } else {
    throw new Error("Unsupported file type. Please use .docx, .pdf, .txt or .md.");
  }
  const planned = planHeadings(blocks);
  return { html: blocksToHtml(planned), title, chapters: planned.filter((block) => block.tag === "h1").length };
}
