// Dependency-free DOCX and PDF builders for the Cloudflare Worker.
// The editor stores sanitized HTML (see sanitizeHtml in index.js), so this
// module only needs to understand the small set of tags that survive it.

const BLOCK_TAGS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "li"]);

function decodeEntities(value) {
  return String(value || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/gi, "&");
}

// Convert sanitized manuscript HTML into a flat list of blocks with styled runs.
export function htmlToBlocks(html) {
  const blocks = [];
  const style = { bold: 0, italic: 0, underline: 0, strike: 0 };
  const blockStack = [];
  let current = null;

  const currentType = () => {
    for (let i = blockStack.length - 1; i >= 0; i--) {
      const tag = blockStack[i];
      if (/^h[1-6]$/.test(tag)) return tag;
      if (tag === "blockquote") return "quote";
      if (tag === "li") return "li";
    }
    return "p";
  };
  const flush = () => {
    if (current && current.runs.some((run) => run.text.trim())) {
      current.runs = current.runs.filter((run) => run.text.length);
      // Trim leading/trailing whitespace across the block.
      current.runs[0].text = current.runs[0].text.replace(/^\s+/, "");
      const last = current.runs[current.runs.length - 1];
      last.text = last.text.replace(/\s+$/, "");
      blocks.push(current);
    }
    current = null;
  };
  const addText = (text) => {
    if (!text) return;
    if (!current) current = { type: currentType(), runs: [] };
    current.runs.push({
      text,
      bold: style.bold > 0 || /^h[1-6]$/.test(current.type),
      italic: style.italic > 0 || current.type === "quote",
      underline: style.underline > 0,
      strike: style.strike > 0,
    });
  };

  const tokens = String(html || "").split(/(<[^>]+>)/g);
  for (const token of tokens) {
    if (!token) continue;
    const tagMatch = token.match(/^<\s*(\/)?\s*([a-z0-9]+)/i);
    if (!tagMatch) {
      addText(decodeEntities(token).replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " "));
      continue;
    }
    const closing = Boolean(tagMatch[1]);
    const tag = tagMatch[2].toLowerCase();
    if (tag === "br") {
      if (current) current.runs.push({ text: "\n", bold: false, italic: false, underline: false, strike: false });
      continue;
    }
    if (tag === "hr") {
      flush();
      blocks.push({ type: "hr", runs: [] });
      continue;
    }
    if (BLOCK_TAGS.has(tag)) {
      flush();
      if (closing) {
        const index = blockStack.lastIndexOf(tag);
        if (index >= 0) blockStack.splice(index, 1);
      } else {
        blockStack.push(tag);
      }
      continue;
    }
    const delta = closing ? -1 : 1;
    if (tag === "strong" || tag === "b") style.bold = Math.max(0, style.bold + delta);
    else if (tag === "em" || tag === "i") style.italic = Math.max(0, style.italic + delta);
    else if (tag === "u") style.underline = Math.max(0, style.underline + delta);
    else if (tag === "s" || tag === "strike") style.strike = Math.max(0, style.strike + delta);
  }
  flush();
  return blocks;
}

// ---------------------------------------------------------------- ZIP / DOCX

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// Build an uncompressed (stored) ZIP archive. Word reads stored entries fine.
export function buildZip(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = typeof file.data === "string" ? encoder.encode(file.data) : file.data;
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, 0, true);
    local.setUint16(12, 0x21, true); // 1980-01-01
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), name, data);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(10, 0, true);
    entry.setUint16(12, 0, true);
    entry.setUint16(14, 0x21, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const parts = [...chunks, ...central, new Uint8Array(end.buffer)];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let position = 0;
  for (const part of parts) {
    output.set(part, position);
    position += part.length;
  }
  return output;
}

function xmlEscape(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // Strip characters that are illegal in XML 1.0.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\uFFFE\uFFFF]/g, "");
}

function docxRun(run) {
  const props = [];
  if (run.bold) props.push("<w:b/>");
  if (run.italic) props.push("<w:i/>");
  if (run.underline) props.push('<w:u w:val="single"/>');
  if (run.strike) props.push("<w:strike/>");
  const rPr = props.length ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  return run.text.split("\n").map((part, index) => {
    const br = index > 0 ? "<w:br/>" : "";
    return `<w:r>${rPr}${br}<w:t xml:space="preserve">${xmlEscape(part)}</w:t></w:r>`;
  }).join("");
}

export function buildDocx(html, title) {
  const blocks = htmlToBlocks(html);
  const body = blocks.map((block) => {
    if (block.type === "hr") {
      return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C0AB9A"/></w:pBdr></w:pPr></w:p>';
    }
    let style = "";
    if (/^h[1-6]$/.test(block.type)) style = `Heading${block.type[1]}`;
    else if (block.type === "quote") style = "Quote";
    else if (block.type === "li") style = "ListParagraph";
    const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
    const bullet = block.type === "li" ? docxRun({ text: "• ", bold: false, italic: false, underline: false, strike: false }) : "";
    return `<w:p>${pPr}${bullet}${block.runs.map(docxRun).join("")}</w:p>`;
  }).join("") || "<w:p/>";

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const headingStyles = [1, 2, 3, 4, 5, 6].map((level) => {
    const size = [40, 32, 28, 26, 24, 24][level - 1];
    return `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="3F3027"/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  }).join("");
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${headingStyles}<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr><w:rPr><w:i/><w:color w:val="7B5C4B"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:style></w:styles>`;

  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  return buildZip([
    { name: "[Content_Types].xml", data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>' },
    { name: "_rels/.rels", data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>' },
    { name: "word/_rels/document.xml.rels", data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: "word/document.xml", data: documentXml },
    { name: "word/styles.xml", data: stylesXml },
    { name: "docProps/core.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEscape(title)}</dc:title><dc:creator>Magnolia Margin</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>` },
  ]);
}

// Standard manuscript format as Word: Times New Roman 12 pt, double spaced,
// half-inch first-line indents, a title page with the word count, chapters
// on new pages a third of the way down, "#" scene breaks and a running
// header "Surname / TITLE / page" from the first page of text.
export function buildSubmissionDocx(html, title, options = {}) {
  const blocks = htmlToBlocks(html);
  const author = String(options.author || "").trim();
  const bookTitle = String(title || "Manuscript");
  const levels = blocks.map((block) => (/^h([1-6])$/.exec(block.type) || [])[1]).filter(Boolean).map(Number);
  const topLevel = levels.length ? "h" + Math.min(...levels) : "";
  const wordTotal = blocks.reduce((sum, block) => sum + (block.runs.map((run) => run.text).join("").match(/[A-Za-z0-9](?:[A-Za-z0-9'’-]*[A-Za-z0-9])?/g) || []).length, 0);
  const plain = (text) => `<w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
  const para = (pPr, runs) => `<w:p><w:pPr>${pPr}</w:pPr>${runs}</w:p>`;
  // Paragraph properties must follow the schema order: keepNext,
  // pageBreakBefore, tabs, spacing, ind, jc.
  const centre = '<w:jc w:val="center"/>';
  const out = [];

  // Title page: contact left and word count right on one line (right tab),
  // then the title and byline centred halfway down.
  const countText = "About " + roundedWordCount(wordTotal).toLocaleString("en-US") + " words";
  out.push(para('<w:tabs><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:line="240" w:lineRule="auto"/>', plain(author) + '<w:r><w:tab/></w:r>' + plain(countText)));
  out.push(para('<w:spacing w:before="5040"/>' + centre, plain(bookTitle.toUpperCase())));
  out.push(para(centre, plain(author ? "by " + author : "")));

  let firstChapter = true;
  blocks.forEach((block, index) => {
    const isHeading = /^h[1-6]$/.test(block.type);
    // The first block of the text always starts a new page after the title page.
    const pageBreak = index === 0 || (block.type === topLevel && !firstChapter) ? '<w:pageBreakBefore/>' : "";
    if (block.type === "hr") { out.push(para(pageBreak + centre, plain("#"))); return; }
    if (block.type === topLevel) {
      firstChapter = false;
      out.push(para('<w:keepNext/>' + pageBreak + '<w:spacing w:before="3360" w:after="480"/>' + centre, block.runs.map(docxRun).join("")));
      return;
    }
    if (isHeading) {
      out.push(para('<w:keepNext/>' + pageBreak + '<w:spacing w:before="480" w:after="480"/>' + centre, block.runs.map(docxRun).join("")));
      return;
    }
    const indent = block.type === "quote" || block.type === "li" ? '<w:ind w:left="720"/>' : '<w:ind w:firstLine="720"/>';
    const bullet = block.type === "li" ? plain("• ") : "";
    out.push(para(pageBreak + indent, bullet + block.runs.map(docxRun).join("")));
  });
  if (!blocks.length) out.push(para('<w:pageBreakBefore/>', ""));
  out.push(para('<w:spacing w:before="480"/>' + centre, plain("END")));

  const surname = author ? author.split(/\s+/).pop() : "";
  const shortTitle = bookTitle.split(/\s+/).slice(0, 4).join(" ").toUpperCase();
  const headerText = [surname, shortTitle].filter(Boolean).join(" / ") + " / ";
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${ns}><w:p><w:pPr><w:jc w:val="right"/><w:spacing w:line="240" w:lineRule="auto"/></w:pPr>${plain(headerText)}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:hdr>`;
  const firstHeaderXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${ns}><w:p/></w:hdr>`;
  // Page numbers start at 0 on the title page, so the first page of text is 1.
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${ns}><w:body>${out.join("")}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:headerReference w:type="first" r:id="rId3"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:pgNumType w:start="0"/><w:titlePg/></w:sectPr></w:body></w:document>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman" w:eastAsia="Times New Roman"/><w:color w:val="000000"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:widowControl/><w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`;
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  return buildZip([
    { name: "[Content_Types].xml", data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>' },
    { name: "_rels/.rels", data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>' },
    { name: "word/_rels/document.xml.rels", data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/></Relationships>' },
    { name: "word/document.xml", data: documentXml },
    { name: "word/styles.xml", data: stylesXml },
    { name: "word/header1.xml", data: headerXml },
    { name: "word/header2.xml", data: firstHeaderXml },
    { name: "docProps/core.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEscape(bookTitle)}</dc:title><dc:creator>${xmlEscape(author || "Magnolia Margin")}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>` },
  ]);
}

// ---------------------------------------------------------------------- PDF

// Times-Roman advance widths (1/1000 em) from the standard AFM, ASCII 32-126.
const TIMES_WIDTHS = [
  250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278,
  500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 278, 278, 564, 564, 564, 444,
  921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722,
  556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611, 333, 278, 333, 469, 500,
  333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500,
  500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541,
];
const EXTRA_WIDTHS = { "“": 444, "”": 444, "‘": 333, "’": 333, "—": 1000, "–": 500, "…": 1000, "•": 350, "€": 500 };
function charWidth(ch, bold) {
  const code = ch.codePointAt(0);
  const width = code >= 32 && code <= 126 ? TIMES_WIDTHS[code - 32] : (EXTRA_WIDTHS[ch] || 500);
  return bold ? width * 1.1 : width;
}
function textWidth(text, size, bold) {
  let total = 0;
  for (const ch of text) total += charWidth(ch, bold);
  return (total / 1000) * size;
}

// Map Unicode into WinAnsi (the standard PDF Type1 encoding).
const WIN_ANSI = { "€": 0x80, "‚": 0x82, "„": 0x84, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "™": 0x99 };
function pdfString(text) {
  let output = "";
  for (const ch of text) {
    let code = WIN_ANSI[ch] ?? ch.codePointAt(0);
    if (code > 255) code = 63; // "?" for characters outside WinAnsi
    if (ch === "(" || ch === ")" || ch === "\\") output += "\\" + ch;
    else if (code < 32 || code > 126) output += "\\" + code.toString(8).padStart(3, "0");
    else output += ch;
  }
  return "(" + output + ")";
}

function fontKey(run) {
  if (run.bold && run.italic) return "F4";
  if (run.bold) return "F2";
  if (run.italic) return "F3";
  return "F1";
}

// Round a word count the way submission guidelines expect.
export function roundedWordCount(words) {
  if (words < 1000) return Math.max(100, Math.round(words / 100) * 100);
  if (words < 10000) return Math.round(words / 500) * 500;
  return Math.round(words / 1000) * 1000;
}

// options.submission: standard manuscript format (12 pt, double spaced,
// indented paragraphs, chapters on new pages, a running header and a
// title page). options.author is used on the title page and header.
export function buildPdf(html, title, options = {}) {
  const submission = Boolean(options.submission);
  const author = String(options.author || "").trim();
  const PAGE_W = 612, PAGE_H = 792, MARGIN = 72;
  const maxWidth = PAGE_W - MARGIN * 2;
  const blocks = htmlToBlocks(html);
  const pages = [];
  let ops = [];
  let y = PAGE_H - MARGIN;
  const newPage = () => {
    if (ops.length) pages.push(ops.join("\n"));
    ops = [];
    y = PAGE_H - MARGIN;
  };
  const centred = (text, size, font, atY) => {
    const width = textWidth(text, size, font === "F2" || font === "F4");
    ops.push(`BT 0 0 0 rg /${font} ${size} Tf ${(MARGIN + (maxWidth - width) / 2).toFixed(2)} ${atY.toFixed(2)} Td ${pdfString(text)} Tj ET`);
  };

  const levels = blocks.map((block) => (/^h([1-6])$/.exec(block.type) || [])[1]).filter(Boolean).map(Number);
  const topLevel = levels.length ? "h" + Math.min(...levels) : "";
  const wordTotal = blocks.reduce((sum, block) => sum + (block.runs.map((run) => run.text).join("").match(/[A-Za-z0-9](?:[A-Za-z0-9'’-]*[A-Za-z0-9])?/g) || []).length, 0);
  const bookTitle = String(title || "Manuscript");
  if (submission) {
    // Title page: contact block top left, word count top right, title centred.
    if (author) ops.push(`BT 0 0 0 rg /F1 12 Tf ${MARGIN} ${PAGE_H - MARGIN - 12} Td ${pdfString(author)} Tj ET`);
    const countText = "About " + roundedWordCount(wordTotal).toLocaleString("en-US") + " words";
    ops.push(`BT 0 0 0 rg /F1 12 Tf ${(PAGE_W - MARGIN - textWidth(countText, 12, false)).toFixed(2)} ${PAGE_H - MARGIN - 12} Td ${pdfString(countText)} Tj ET`);
    centred(bookTitle.toUpperCase(), 12, "F1", PAGE_H / 2 + 12);
    if (author) centred("by " + author, 12, "F1", PAGE_H / 2 - 12);
    newPage();
  }

  const heading = submission ? { h1: 12, h2: 12, h3: 12, h4: 12, h5: 12, h6: 12 } : { h1: 22, h2: 18, h3: 15, h4: 13, h5: 12, h6: 12 };
  let pageHasText = false;
  for (const block of blocks) {
    if (submission && block.type === topLevel) {
      // Chapters start a third of the way down a fresh page.
      if (pageHasText || ops.length) newPage();
      y = PAGE_H - MARGIN - 168;
    }
    if (submission && block.type === "hr") {
      if (y - 24 < MARGIN) newPage();
      y -= 24;
      centred("#", 12, "F1", y);
      pageHasText = true;
      continue;
    }
    if (block.type === "hr") {
      if (y - 24 < MARGIN) newPage();
      y -= 12;
      ops.push(`0.75 0.67 0.6 RG 0.6 w ${MARGIN + maxWidth / 3} ${y} m ${MARGIN + (maxWidth * 2) / 3} ${y} l S`);
      y -= 12;
      continue;
    }
    const size = heading[block.type] || 12;
    const isHeading = Boolean(/^h[1-6]$/.test(block.type));
    const leading = submission ? 24 : size * 1.5;
    const indent = block.type === "quote" || block.type === "li" ? (submission ? 36 : 24) : 0;
    const firstIndent = submission && block.type === "p" ? 36 : 0;
    const before = submission ? (isHeading && block.type !== topLevel ? 24 : 0) : (isHeading ? size * 0.8 : 0);
    const after = submission ? (isHeading ? 24 : 0) : (isHeading ? size * 0.4 : 8);
    const runs = block.type === "li"
      ? [{ text: "• ", bold: false, italic: false }, ...block.runs]
      : block.runs;

    // Break runs into words while keeping each word's font.
    const lines = [];
    let line = [];
    let lineWidth = 0;
    const pushLine = () => { lines.push(line); line = []; lineWidth = 0; };
    for (const run of runs) {
      const parts = run.text.split(/(\n|\s+)/);
      for (const part of parts) {
        if (!part) continue;
        if (part === "\n") { pushLine(); continue; }
        const isSpace = /^\s+$/.test(part);
        const text = isSpace ? " " : part;
        const width = textWidth(text, size, run.bold);
        if (!isSpace && lineWidth + width > maxWidth - indent - (lines.length ? 0 : firstIndent) && line.length) pushLine();
        if (isSpace && !line.length) continue;
        line.push({ text, font: fontKey(run), width });
        lineWidth += width;
      }
    }
    if (line.length) pushLine();

    y -= before;
    for (const words of lines) {
      while (words.length && words[words.length - 1].text === " ") words.pop();
      if (y - leading < MARGIN) newPage();
      y -= leading;
      const lineWidth = words.reduce((sum, word) => sum + word.width, 0);
      let x = MARGIN + indent + (words === lines[0] ? firstIndent : 0);
      if (submission && isHeading) x = MARGIN + (maxWidth - lineWidth) / 2;
      pageHasText = true;
      const color = submission ? "0 0 0 rg" : heading[block.type] ? "0.25 0.19 0.15 rg" : block.type === "quote" ? "0.48 0.36 0.29 rg" : "0.09 0.08 0.07 rg";
      const segments = [];
      for (const word of words) {
        const last = segments[segments.length - 1];
        if (last && last.font === word.font) last.text += word.text;
        else segments.push({ font: word.font, text: word.text, x });
        x += word.width;
      }
      for (const segment of segments) {
        ops.push(`BT ${color} /${segment.font} ${size} Tf ${segment.x.toFixed(2)} ${y.toFixed(2)} Td ${pdfString(segment.text)} Tj ET`);
      }
    }
    y -= after;
  }
  newPage();
  if (!pages.length) pages.push("");

  // Assemble the PDF objects.
  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const catalogId = add(null);
  const pagesId = add(null);
  const fonts = {
    F1: add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>"),
    F2: add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>"),
    F3: add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic /Encoding /WinAnsiEncoding >>"),
    F4: add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-BoldItalic /Encoding /WinAnsiEncoding >>"),
  };
  const fontDict = Object.entries(fonts).map(([key, id]) => `/${key} ${id} 0 R`).join(" ");
  const pageIds = [];
  const surname = author ? author.split(/\s+/).pop() : "";
  const shortTitle = bookTitle.split(/\s+/).slice(0, 4).join(" ").toUpperCase();
  pages.forEach((content, index) => {
    let footer = `BT 0.48 0.36 0.29 rg /F1 9 Tf ${PAGE_W / 2 - 6} 40 Td ${pdfString(String(index + 1))} Tj ET`;
    if (submission) {
      // Running header "Surname / TITLE / page", skipped on the title page.
      const header = [surname, shortTitle, String(index)].filter(Boolean).join(" / ");
      footer = index === 0 ? "" : `BT 0 0 0 rg /F1 12 Tf ${(PAGE_W - MARGIN - textWidth(header, 12, false)).toFixed(2)} ${PAGE_H - 42} Td ${pdfString(header)} Tj ET`;
    }
    const stream = [content, footer].filter(Boolean).join("\n");
    const streamId = add(`<< /Length ${new TextEncoder().encode(stream).length} >>\nstream\n${stream}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << ${fontDict} >> >> /Contents ${streamId} 0 R >>`));
  });
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  const infoId = add(`<< /Title ${pdfString(String(title || "Manuscript"))} /Producer (Magnolia Margin) >>`);

  let pdf = "%PDF-1.4\n%âãÏÓ\n";
  const offsets = [];
  // Offsets must be counted in bytes; every character we emit is 1 byte
  // (latin-1) because pdfString escapes anything outside ASCII.
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
  return bytes;
}

// ------------------------------------------------------------------ Markdown

function markdownEscape(text) {
  return text.replace(/([\\`*_~[\]<>])/g, "\\$1");
}
function markdownRuns(runs) {
  return runs.map((run) => {
    const lead = run.text.match(/^\s*/)[0];
    const trail = run.text.slice(lead.length).match(/\s*$/)[0];
    let core = run.text.slice(lead.length, run.text.length - trail.length);
    if (!core) return run.text.replace(/\n/g, "  \n");
    core = markdownEscape(core).replace(/\n/g, "  \n");
    if (run.strike) core = "~~" + core + "~~";
    if (run.italic && !run.quote) core = "*" + core + "*";
    if (run.bold && !run.heading) core = "**" + core + "**";
    return lead + core + trail;
  }).join("").replace(/\*\*\*\*/g, "").replace(/(?<!\*)\*\*(?!\*)/g, "**");
}

export function buildMarkdown(html, title) {
  const lines = [];
  let previous = null;
  for (const block of htmlToBlocks(html)) {
    if (block.type === "hr") { lines.push("", "* * *", ""); previous = "hr"; continue; }
    const heading = /^h([1-6])$/.exec(block.type);
    const runs = block.runs.map((run) => ({ ...run, heading: Boolean(heading), quote: block.type === "quote" }));
    let text = markdownRuns(runs).trim();
    if (!heading) text = text.replace(/^(#{1,6}\s|[-+]\s|\d+\.\s)/, "\\$1");
    if (heading) {
      lines.push("", "#".repeat(Number(heading[1])) + " " + text, "");
    } else if (block.type === "quote") {
      lines.push(previous === "quote" ? ">" : "", "> " + text.replace(/\n/g, "\n> "));
    } else if (block.type === "li") {
      if (previous !== "li") lines.push("");
      lines.push("- " + text);
    } else {
      lines.push("", text);
    }
    previous = block.type;
  }
  const body = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const hasTitleHeading = /^# /.test(body);
  return ((title && !hasTitleHeading ? "# " + title + "\n\n" : "") + body + "\n");
}

// ---------------------------------------------------------------------- EPUB

function xhtmlRuns(runs) {
  return runs.map((run) => {
    let text = xmlEscape(run.text).replace(/\n/g, "<br/>");
    if (run.underline) text = `<span class="u">${text}</span>`;
    if (run.strike) text = `<del>${text}</del>`;
    if (run.italic && !run.quote) text = `<em>${text}</em>`;
    if (run.bold && !run.heading) text = `<strong>${text}</strong>`;
    return text;
  }).join("");
}

function xhtmlPage(title, body, lang) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
<head><meta charset="UTF-8"/><title>${xmlEscape(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
${body}
</body>
</html>
`;
}

const EPUB_CSS = `body { font-family: Georgia, "Times New Roman", serif; line-height: 1.5; margin: 0 5%; }
h1, h2, h3, h4, h5, h6 { font-family: Georgia, serif; line-height: 1.2; margin: 1.5em 0 0.8em; text-align: center; }
h1 { font-size: 1.6em; margin-top: 3em; }
p { margin: 0; text-indent: 1.4em; text-align: justify; }
h1 + p, h2 + p, h3 + p, hr + p, blockquote + p, .first { text-indent: 0; }
blockquote { margin: 1em 2em; font-style: italic; }
blockquote p { text-indent: 0; }
hr { border: 0; text-align: center; margin: 1.5em 0; }
hr::after { content: "* * *"; letter-spacing: 0.5em; }
.u { text-decoration: underline; }
.title-page { text-align: center; margin-top: 30%; }
.title-page h1 { font-size: 2em; margin: 0 0 0.5em; }
.title-page p { text-indent: 0; text-align: center; font-style: italic; }
nav ol { list-style: none; padding-left: 0; }
nav li { margin: 0.4em 0; }
`;

function blocksToXhtml(blocks) {
  const out = [];
  let inList = false;
  for (const block of blocks) {
    if (block.type !== "li" && inList) { out.push("</ul>"); inList = false; }
    const heading = /^h([1-6])$/.exec(block.type);
    const runs = block.runs.map((run) => ({ ...run, heading: Boolean(heading), quote: block.type === "quote" }));
    if (block.type === "hr") out.push("<hr/>");
    else if (heading) out.push(`<${block.type}>${xhtmlRuns(runs)}</${block.type}>`);
    else if (block.type === "quote") out.push(`<blockquote><p>${xhtmlRuns(runs)}</p></blockquote>`);
    else if (block.type === "li") {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${xhtmlRuns(runs)}</li>`);
    } else out.push(`<p>${xhtmlRuns(runs)}</p>`);
  }
  if (inList) out.push("</ul>");
  return out.join("\n");
}

// Reader view for share links: the manuscript rebuilt from plain text runs,
// so nothing from the stored HTML (attributes, scripts, styles) survives.
export function buildReaderHtml(html) {
  return blocksToXhtml(htmlToBlocks(html));
}

function blockText(block) {
  return block.runs.map((run) => run.text).join("").replace(/\s+/g, " ").trim();
}

// Split a manuscript into chapters at its top-level headings.
export function splitChapters(blocks) {
  const levels = blocks.map((block) => (/^h([1-6])$/.exec(block.type) || [])[1]).filter(Boolean).map(Number);
  // Same rule as the editor: the highest heading level used more than once.
  const repeated = [...new Set(levels)].filter((level) => levels.filter((value) => value === level).length >= 2);
  const top = repeated.length ? Math.min(...repeated) : levels.length ? Math.min(...levels) : 0;
  const chapters = [];
  let current = null;
  for (const block of blocks) {
    if (top && block.type === "h" + top) {
      current = { title: blockText(block) || "Chapter " + (chapters.length + 1), blocks: [block] };
      chapters.push(current);
    } else {
      if (!current) { current = { title: "", blocks: [] }; chapters.push(current); }
      current.blocks.push(block);
    }
  }
  return chapters.filter((chapter) => chapter.blocks.length);
}

function stableId(text) {
  const hex = crc32(new TextEncoder().encode(text)).toString(16).padStart(8, "0");
  const more = crc32(new TextEncoder().encode(text + "#")).toString(16).padStart(8, "0");
  return `urn:uuid:${hex}-${more.slice(0, 4)}-4${more.slice(5, 8)}-8${hex.slice(1, 4)}-${hex}${more.slice(0, 4)}`;
}

export function buildEpub(html, title, options = {}) {
  const bookTitle = String(title || "Untitled manuscript");
  const lang = options.language || "en";
  const author = options.author || "";
  const modified = (options.modified || new Date()).toISOString().replace(/\.\d+Z$/, "Z");
  const identifier = options.identifier || stableId(bookTitle + "|" + String(options.seed || ""));
  const chapters = splitChapters(htmlToBlocks(html));
  if (!chapters.length) chapters.push({ title: "", blocks: [] });
  const files = chapters.map((chapter, index) => ({
    id: "chapter-" + (index + 1),
    href: "chapter-" + (index + 1) + ".xhtml",
    title: chapter.title || (index === 0 ? "Opening" : "Section " + (index + 1)),
    body: blocksToXhtml(chapter.blocks) || "<p></p>",
  }));
  const titlePage = xhtmlPage(bookTitle, `<section class="title-page" epub:type="titlepage"><h1>${xmlEscape(bookTitle)}</h1>${author ? `<p>${xmlEscape(author)}</p>` : ""}</section>`, lang);
  const nav = xhtmlPage("Contents", `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>\n${files.map((file) => `<li><a href="${file.href}">${xmlEscape(file.title)}</a></li>`).join("\n")}\n</ol></nav>`, lang);
  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="${xmlEscape(identifier)}"/><meta name="dtb:depth" content="1"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>
<docTitle><text>${xmlEscape(bookTitle)}</text></docTitle>
<navMap>
${files.map((file, index) => `<navPoint id="nav-${index + 1}" playOrder="${index + 1}"><navLabel><text>${xmlEscape(file.title)}</text></navLabel><content src="${file.href}"/></navPoint>`).join("\n")}
</navMap>
</ncx>
`;
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book-id">${xmlEscape(identifier)}</dc:identifier>
<dc:title>${xmlEscape(bookTitle)}</dc:title>
<dc:language>${xmlEscape(lang)}</dc:language>
${author ? `<dc:creator>${xmlEscape(author)}</dc:creator>\n` : ""}<meta property="dcterms:modified">${modified}</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="style" href="style.css" media-type="text/css"/>
<item id="title-page" href="title.xhtml" media-type="application/xhtml+xml"/>
${files.map((file) => `<item id="${file.id}" href="${file.href}" media-type="application/xhtml+xml"/>`).join("\n")}
</manifest>
<spine toc="ncx">
<itemref idref="title-page"/>
<itemref idref="nav" linear="no"/>
${files.map((file) => `<itemref idref="${file.id}"/>`).join("\n")}
</spine>
</package>
`;
  return buildZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: `<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n` },
    { name: "OEBPS/content.opf", data: opf },
    { name: "OEBPS/toc.ncx", data: ncx },
    { name: "OEBPS/nav.xhtml", data: nav },
    { name: "OEBPS/style.css", data: EPUB_CSS },
    { name: "OEBPS/title.xhtml", data: titlePage },
    ...files.map((file) => ({ name: "OEBPS/" + file.href, data: xhtmlPage(file.title, file.body, lang) })),
  ]);
}
