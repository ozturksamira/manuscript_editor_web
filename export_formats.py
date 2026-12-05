"""Markdown and EPUB exports for the Flask app.

Mirrors src/exporters.js (buildMarkdown, buildEpub) so both servers produce
the same files from the sanitized manuscript HTML.
"""

import io
import re
import uuid
import zipfile
from datetime import datetime, timezone
from html import escape
from html.parser import HTMLParser

BLOCK_TAGS = {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "li"}


class _BlockParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks = []
        self.stack = []
        self.current = None
        self.style = {"bold": 0, "italic": 0, "underline": 0, "strike": 0}

    def _type(self):
        for tag in reversed(self.stack):
            if re.fullmatch(r"h[1-6]", tag):
                return tag
            if tag == "blockquote":
                return "quote"
            if tag == "li":
                return "li"
        return "p"

    def _flush(self):
        block = self.current
        self.current = None
        if not block or not any(run["text"].strip() for run in block["runs"]):
            return
        runs = [run for run in block["runs"] if run["text"]]
        runs[0]["text"] = runs[0]["text"].lstrip()
        runs[-1]["text"] = runs[-1]["text"].rstrip()
        block["runs"] = runs
        self.blocks.append(block)

    def _add(self, text):
        if not text:
            return
        if self.current is None:
            self.current = {"type": self._type(), "runs": []}
        kind = self.current["type"]
        self.current["runs"].append({
            "text": text,
            "bold": self.style["bold"] > 0 or bool(re.fullmatch(r"h[1-6]", kind)),
            "italic": self.style["italic"] > 0 or kind == "quote",
            "underline": self.style["underline"] > 0,
            "strike": self.style["strike"] > 0,
        })

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag == "br":
            if self.current is not None:
                self.current["runs"].append({"text": "\n", "bold": False, "italic": False, "underline": False, "strike": False})
        elif tag == "hr":
            self._flush()
            self.blocks.append({"type": "hr", "runs": []})
        elif tag in BLOCK_TAGS:
            self._flush()
            self.stack.append(tag)
        else:
            self._style(tag, 1)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in BLOCK_TAGS:
            self._flush()
            if tag in self.stack:
                index = len(self.stack) - 1 - self.stack[::-1].index(tag)
                del self.stack[index]
        else:
            self._style(tag, -1)

    def _style(self, tag, delta):
        key = {"strong": "bold", "b": "bold", "em": "italic", "i": "italic", "u": "underline", "s": "strike", "strike": "strike"}.get(tag)
        if key:
            self.style[key] = max(0, self.style[key] + delta)

    def handle_data(self, data):
        self._add(re.sub(r" {2,}", " ", re.sub(r"[\r\n\t]+", " ", data)))


def html_to_blocks(content):
    parser = _BlockParser()
    parser.feed(content or "")
    parser.close()
    parser._flush()
    return parser.blocks


def _md_escape(text):
    return re.sub(r"([\\`*_~\[\]<>])", r"\\\1", text)


def _md_runs(runs, heading, quote):
    out = []
    for run in runs:
        text = run["text"]
        lead = re.match(r"^\s*", text).group(0)
        core = text[len(lead):]
        trail = re.search(r"\s*$", core).group(0)
        core = core[: len(core) - len(trail)]
        if not core:
            out.append(text.replace("\n", "  \n"))
            continue
        core = _md_escape(core).replace("\n", "  \n")
        if run["strike"]:
            core = f"~~{core}~~"
        if run["italic"] and not quote:
            core = f"*{core}*"
        if run["bold"] and not heading:
            core = f"**{core}**"
        out.append(lead + core + trail)
    return "".join(out).replace("****", "")


def html_to_markdown(content, title=""):
    lines = []
    previous = None
    for block in html_to_blocks(content):
        kind = block["type"]
        if kind == "hr":
            lines += ["", "* * *", ""]
            previous = "hr"
            continue
        heading = re.fullmatch(r"h([1-6])", kind)
        text = _md_runs(block["runs"], bool(heading), kind == "quote").strip()
        if not heading:
            text = re.sub(r"^(#{1,6}\s|[-+]\s|\d+\.\s)", r"\\\1", text)
        if heading:
            lines += ["", "#" * int(heading.group(1)) + " " + text, ""]
        elif kind == "quote":
            lines += [">" if previous == "quote" else "", "> " + text.replace("\n", "\n> ")]
        elif kind == "li":
            if previous != "li":
                lines.append("")
            lines.append("- " + text)
        else:
            lines += ["", text]
        previous = kind
    body = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    prefix = f"# {title}\n\n" if title and not body.startswith("# ") else ""
    return prefix + body + "\n"


def _xhtml_runs(runs, heading, quote):
    out = []
    for run in runs:
        text = escape(run["text"], quote=False).replace("\n", "<br/>")
        if run["underline"]:
            text = f'<span class="u">{text}</span>'
        if run["strike"]:
            text = f"<del>{text}</del>"
        if run["italic"] and not quote:
            text = f"<em>{text}</em>"
        if run["bold"] and not heading:
            text = f"<strong>{text}</strong>"
        out.append(text)
    return "".join(out)


def _blocks_to_xhtml(blocks):
    out = []
    in_list = False
    for block in blocks:
        kind = block["type"]
        if kind != "li" and in_list:
            out.append("</ul>")
            in_list = False
        heading = bool(re.fullmatch(r"h[1-6]", kind))
        runs = _xhtml_runs(block["runs"], heading, kind == "quote")
        if kind == "hr":
            out.append("<hr/>")
        elif heading:
            out.append(f"<{kind}>{runs}</{kind}>")
        elif kind == "quote":
            out.append(f"<blockquote><p>{runs}</p></blockquote>")
        elif kind == "li":
            if not in_list:
                out.append("<ul>")
                in_list = True
            out.append(f"<li>{runs}</li>")
        else:
            out.append(f"<p>{runs}</p>")
    if in_list:
        out.append("</ul>")
    return "\n".join(out)


def reader_html(content):
    """Mirror of buildReaderHtml in src/exporters.js: the manuscript rebuilt
    from plain text runs for the share-link reader page."""
    return _blocks_to_xhtml(html_to_blocks(content))


def split_chapters(blocks):
    levels = [int(block["type"][1]) for block in blocks if re.fullmatch(r"h[1-6]", block["type"])]
    # Same rule as the editor: the highest heading level used more than once.
    repeated = [level for level in set(levels) if levels.count(level) >= 2]
    top = min(repeated) if repeated else (min(levels) if levels else 0)
    chapters = []
    current = None
    for block in blocks:
        if top and block["type"] == f"h{top}":
            title = re.sub(r"\s+", " ", "".join(run["text"] for run in block["runs"])).strip()
            current = {"title": title or f"Chapter {len(chapters) + 1}", "blocks": [block]}
            chapters.append(current)
        else:
            if current is None:
                current = {"title": "", "blocks": []}
                chapters.append(current)
            current["blocks"].append(block)
    return [chapter for chapter in chapters if chapter["blocks"]]


EPUB_CSS = """body { font-family: Georgia, "Times New Roman", serif; line-height: 1.5; margin: 0 5%; }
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
"""


def _page(title, body, lang):
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n'
        f'<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="{lang}" lang="{lang}">\n'
        f'<head><meta charset="UTF-8"/><title>{escape(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>\n'
        f"<body>\n{body}\n</body>\n</html>\n"
    )


def html_to_epub(content, title, seed="", modified=None, language="en", author=""):
    book_title = title or "Untitled manuscript"
    identifier = "urn:uuid:" + str(uuid.uuid5(uuid.NAMESPACE_URL, f"magnolia-margin:{seed}:{book_title}"))
    stamp = (modified or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ")
    chapters = split_chapters(html_to_blocks(content)) or [{"title": "", "blocks": []}]
    files = []
    for index, chapter in enumerate(chapters, start=1):
        files.append({
            "id": f"chapter-{index}",
            "href": f"chapter-{index}.xhtml",
            "title": chapter["title"] or ("Opening" if index == 1 else f"Section {index}"),
            "body": _blocks_to_xhtml(chapter["blocks"]) or "<p></p>",
        })
    nav_items = "\n".join(f'<li><a href="{f["href"]}">{escape(f["title"])}</a></li>' for f in files)
    nav = _page("Contents", f'<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>\n{nav_items}\n</ol></nav>', language)
    title_page = _page(
        book_title,
        f'<section class="title-page" epub:type="titlepage"><h1>{escape(book_title)}</h1>'
        + (f"<p>{escape(author)}</p>" if author else "") + "</section>",
        language,
    )
    nav_points = "\n".join(
        f'<navPoint id="nav-{i}" playOrder="{i}"><navLabel><text>{escape(f["title"])}</text></navLabel><content src="{f["href"]}"/></navPoint>'
        for i, f in enumerate(files, start=1)
    )
    ncx = (
        '<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\n'
        f'<head><meta name="dtb:uid" content="{identifier}"/><meta name="dtb:depth" content="1"/>'
        '<meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>\n'
        f"<docTitle><text>{escape(book_title)}</text></docTitle>\n<navMap>\n{nav_points}\n</navMap>\n</ncx>\n"
    )
    manifest = "\n".join(f'<item id="{f["id"]}" href="{f["href"]}" media-type="application/xhtml+xml"/>' for f in files)
    spine = "\n".join(f'<itemref idref="{f["id"]}"/>' for f in files)
    creator = f"<dc:creator>{escape(author)}</dc:creator>\n" if author else ""
    opf = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="{language}">\n'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n'
        f'<dc:identifier id="book-id">{identifier}</dc:identifier>\n<dc:title>{escape(book_title)}</dc:title>\n'
        f'<dc:language>{language}</dc:language>\n{creator}<meta property="dcterms:modified">{stamp}</meta>\n</metadata>\n'
        '<manifest>\n<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>\n'
        '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>\n'
        '<item id="style" href="style.css" media-type="text/css"/>\n'
        '<item id="title-page" href="title.xhtml" media-type="application/xhtml+xml"/>\n'
        f"{manifest}\n</manifest>\n"
        f'<spine toc="ncx">\n<itemref idref="title-page"/>\n<itemref idref="nav" linear="no"/>\n{spine}\n</spine>\n</package>\n'
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(zipfile.ZipInfo("mimetype"), "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        container = (
            '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
            '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n'
        )
        for name, data in [
            ("META-INF/container.xml", container),
            ("OEBPS/content.opf", opf),
            ("OEBPS/toc.ncx", ncx),
            ("OEBPS/nav.xhtml", nav),
            ("OEBPS/style.css", EPUB_CSS),
            ("OEBPS/title.xhtml", title_page),
        ] + [(f"OEBPS/{f['href']}", _page(f["title"], f["body"], language)) for f in files]:
            archive.writestr(name, data, compress_type=zipfile.ZIP_DEFLATED)
    buffer.seek(0)
    return buffer


def rounded_word_count(words):
    """Mirror of roundedWordCount in src/exporters.js."""
    if words < 1000:
        return max(100, int(round(words / 100.0)) * 100)
    if words < 10000:
        return int(round(words / 500.0)) * 500
    return int(round(words / 1000.0)) * 1000


def html_to_submission_pdf(content, title, author=""):
    """Standard manuscript format: 12 pt Times, double spaced, indented
    paragraphs, chapters on new pages, title page and running header."""
    from reportlab.lib.enums import TA_CENTER
    from reportlab.lib.pagesizes import LETTER
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import inch
    from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

    blocks = html_to_blocks(content)
    book_title = title or "Manuscript"
    author = (author or "").strip()
    words = sum(len(re.findall(r"[A-Za-z0-9](?:[A-Za-z0-9'’-]*[A-Za-z0-9])?", "".join(r["text"] for r in b["runs"]))) for b in blocks)
    levels = [int(b["type"][1]) for b in blocks if re.fullmatch(r"h[1-6]", b["type"])]
    top = f"h{min(levels)}" if levels else ""
    surname = author.split()[-1] if author else ""
    short_title = " ".join(book_title.split()[:4]).upper()

    body = ParagraphStyle("body", fontName="Times-Roman", fontSize=12, leading=24, firstLineIndent=36)
    quote = ParagraphStyle("quote", parent=body, firstLineIndent=0, leftIndent=36)
    heading = ParagraphStyle("heading", parent=body, firstLineIndent=0, alignment=TA_CENTER, spaceAfter=24)
    centre = ParagraphStyle("centre", parent=heading, spaceAfter=0)

    def markup(runs):
        out = []
        for run in runs:
            text = escape(run["text"], quote=False).replace("\n", "<br/>")
            if run["underline"]:
                text = f"<u>{text}</u>"
            if run["strike"]:
                text = f"<strike>{text}</strike>"
            if run["italic"] and run.get("_kind") != "quote":
                text = f"<i>{text}</i>"
            out.append(text)
        return "".join(out)

    story = [PageBreak()]
    first = True
    for block in blocks:
        kind = block["type"]
        if kind == top:
            if not first:
                story.append(PageBreak())
            story.append(Spacer(1, 168))
            story.append(Paragraph(markup(block["runs"]), heading))
        elif re.fullmatch(r"h[1-6]", kind):
            story.append(Spacer(1, 24))
            story.append(Paragraph(markup(block["runs"]), heading))
        elif kind == "hr":
            story.append(Paragraph("#", centre))
        elif kind in {"quote", "li"}:
            story.append(Paragraph(("• " if kind == "li" else "") + markup(block["runs"]), quote))
        else:
            story.append(Paragraph(markup(block["runs"]), body))
        first = False

    def title_page(canvas, doc):
        canvas.saveState()
        canvas.setFont("Times-Roman", 12)
        height = LETTER[1]
        if author:
            canvas.drawString(inch, height - inch - 12, author)
        canvas.drawRightString(LETTER[0] - inch, height - inch - 12, f"About {rounded_word_count(words):,} words")
        canvas.drawCentredString(LETTER[0] / 2, height / 2 + 12, book_title.upper())
        if author:
            canvas.drawCentredString(LETTER[0] / 2, height / 2 - 12, f"by {author}")
        canvas.restoreState()

    def later_page(canvas, doc):
        canvas.saveState()
        canvas.setFont("Times-Roman", 12)
        header = " / ".join(part for part in [surname, short_title, str(doc.page - 1)] if part)
        canvas.drawRightString(LETTER[0] - inch, LETTER[1] - 42, header)
        canvas.restoreState()

    buffer = io.BytesIO()
    document = SimpleDocTemplate(buffer, pagesize=LETTER, leftMargin=inch, rightMargin=inch, topMargin=inch, bottomMargin=inch, title=book_title, author=author)
    document.build(story, onFirstPage=title_page, onLaterPages=later_page)
    buffer.seek(0)
    return buffer


def html_to_submission_docx(content, title, author=""):
    """Mirror of buildSubmissionDocx in src/exporters.js: standard manuscript
    format as a Word document."""
    import docx
    from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Inches, Pt, Twips

    blocks = html_to_blocks(content)
    book_title = title or "Manuscript"
    author = (author or "").strip()
    words = sum(len(re.findall(r"[A-Za-z0-9](?:[A-Za-z0-9'’-]*[A-Za-z0-9])?", "".join(r["text"] for r in b["runs"]))) for b in blocks)
    levels = [int(b["type"][1]) for b in blocks if re.fullmatch(r"h[1-6]", b["type"])]
    top = f"h{min(levels)}" if levels else ""

    document = docx.Document()
    normal = document.styles["Normal"]
    normal.font.name = "Times New Roman"
    normal.font.size = Pt(12)
    normal.element.rPr.rFonts.set(qn("w:eastAsia"), "Times New Roman")
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(0)
    normal.paragraph_format.line_spacing = 2.0

    section = document.sections[0]
    section.page_width, section.page_height = Inches(8.5), Inches(11)
    for side in ("left_margin", "right_margin", "top_margin", "bottom_margin"):
        setattr(section, side, Inches(1))
    section.different_first_page_header_footer = True
    page_type = OxmlElement("w:pgNumType")
    page_type.set(qn("w:start"), "0")
    # Schema order: pgNumType sits right after pgMar (before cols and titlePg).
    section._sectPr.find(qn("w:pgMar")).addnext(page_type)

    surname = author.split()[-1] if author else ""
    short_title = " ".join(book_title.split()[:4]).upper()
    header = section.header.paragraphs[0]
    header.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    header.paragraph_format.line_spacing = 1.0
    header.add_run(" / ".join(part for part in [surname, short_title] if part) + " / ")
    for kind, text in (("begin", None), (None, " PAGE "), ("separate", None), (None, None), ("end", None)):
        run = header.add_run("1" if kind is None and text is None else "")
        if kind:
            field = OxmlElement("w:fldChar")
            field.set(qn("w:fldCharType"), kind)
            run._r.append(field)
        elif text:
            instr = OxmlElement("w:instrText")
            instr.set(qn("xml:space"), "preserve")
            instr.text = text
            run._r.append(instr)

    contact = document.add_paragraph()
    contact.paragraph_format.line_spacing = 1.0
    contact.paragraph_format.tab_stops.add_tab_stop(Inches(6.5), WD_TAB_ALIGNMENT.RIGHT)
    contact.add_run(f"{author}\tAbout {rounded_word_count(words):,} words")
    title_para = document.add_paragraph(book_title.upper())
    title_para.alignment = WD_ALIGN_PARAGRAPH.CENTER
    title_para.paragraph_format.space_before = Twips(5040)
    byline = document.add_paragraph("by " + author if author else "")
    byline.alignment = WD_ALIGN_PARAGRAPH.CENTER

    def add_runs(paragraph, runs):
        for item in runs:
            run = paragraph.add_run(item["text"])
            run.bold = bool(item["bold"])
            run.italic = bool(item["italic"])
            run.underline = bool(item["underline"])
            run.font.strike = bool(item["strike"])

    first_chapter = True
    for index, block in enumerate(blocks):
        kind = block["type"]
        paragraph = document.add_paragraph()
        fmt = paragraph.paragraph_format
        if index == 0 or (kind == top and not first_chapter):
            fmt.page_break_before = True
        if kind == "hr":
            paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            paragraph.add_run("#")
            continue
        if re.fullmatch(r"h[1-6]", kind):
            if kind == top:
                first_chapter = False
            paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            fmt.keep_with_next = True
            fmt.space_before = Twips(3360 if kind == top else 480)
            fmt.space_after = Twips(480)
            add_runs(paragraph, block["runs"])
            continue
        if kind in {"quote", "li"}:
            fmt.left_indent = Inches(0.5)
            if kind == "li":
                paragraph.add_run("• ")
        else:
            fmt.first_line_indent = Inches(0.5)
        add_runs(paragraph, block["runs"])
    if not blocks:
        document.add_paragraph().paragraph_format.page_break_before = True
    end = document.add_paragraph("END")
    end.alignment = WD_ALIGN_PARAGRAPH.CENTER
    end.paragraph_format.space_before = Twips(480)

    document.core_properties.title = book_title
    document.core_properties.author = author or "Magnolia Margin"
    buffer = io.BytesIO()
    document.save(buffer)
    buffer.seek(0)
    return buffer
