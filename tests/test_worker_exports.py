import io
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import zipfile
import xml.dom.minidom

import docx
import PyPDF2

from export_formats import html_to_markdown


ROOT = Path(__file__).resolve().parent.parent


@unittest.skipUnless(shutil.which("node"), "Node.js is required for Worker tests")
class WorkerExportTest(unittest.TestCase):
    """Runs the Cloudflare Worker end to end and opens its exports with real readers."""

    def test_worker_exports_open_in_word_and_pdf_readers(self):
        with tempfile.TemporaryDirectory() as directory:
            result = subprocess.run(
                ["node", "--no-warnings", "tests/worker_api.mjs", directory],
                cwd=ROOT,
                capture_output=True,
                text=True,
                timeout=120,
            )
            self.assertEqual(result.returncode, 0, result.stdout + "\n" + result.stderr)

            document = docx.Document(str(Path(directory) / "export.docx"))
            paragraphs = [p for p in document.paragraphs if p.text.strip()]
            self.assertEqual(paragraphs[0].text, "Chapter One")
            self.assertEqual(paragraphs[0].style.name, "Heading 1")
            self.assertIn("The lantern “swung” slowly.", [p.text for p in paragraphs])
            bold_runs = [run.text for run in paragraphs[1].runs if run.bold]
            self.assertIn("lantern", bold_runs)

            reader = PyPDF2.PdfReader(io.BytesIO((Path(directory) / "export.pdf").read_bytes()))
            text = "".join(page.extract_text() for page in reader.pages)
            self.assertIn("Chapter One", text)
            self.assertIn("lantern", text)
            self.assertIn("A quote (with brackets).", text)

            # Submission format: title page with author and rounded word count, running header.
            reader = PyPDF2.PdfReader(io.BytesIO((Path(directory) / "submission.pdf").read_bytes()))
            title_page = reader.pages[0].extract_text()
            self.assertIn("Jane Writer", title_page)
            self.assertIn("About 100 words", title_page)
            self.assertIn("CHAPTER ONE", title_page)
            self.assertIn("Writer / CHAPTER ONE / 1", reader.pages[1].extract_text())

            # Submission DOCX: Times 12 pt double spaced, title page, header with a PAGE field.
            submission = docx.Document(str(Path(directory) / "submission.docx"))
            texts = [p.text for p in submission.paragraphs]
            self.assertEqual(texts[0], "Jane Writer\tAbout 100 words")
            self.assertEqual(texts[1], "CHAPTER ONE")
            self.assertEqual(texts[-1], "END")
            self.assertTrue(submission.sections[0].different_first_page_header_footer)
            self.assertEqual(submission.sections[0].header.paragraphs[0].text, "Writer / CHAPTER ONE / 1")
            with zipfile.ZipFile(Path(directory) / "submission.docx") as package:
                styles = package.read("word/styles.xml").decode()
                self.assertIn('w:line="480"', styles)
                self.assertIn("Times New Roman", styles)
                self.assertIn('w:firstLine="720"', package.read("word/document.xml").decode())

            # Markdown matches the Flask exporter byte for byte.
            content = (Path(directory) / "content.html").read_text(encoding="utf-8")
            markdown = (Path(directory) / "export.md").read_text(encoding="utf-8")
            self.assertEqual(markdown, html_to_markdown(content, "Chapter One"))
            self.assertIn("The **lantern** “swung” *slowly*.", markdown)
            self.assertIn("> A quote (with brackets).", markdown)

            # The EPUB is a valid OCF container with well-formed XHTML.
            with zipfile.ZipFile(Path(directory) / "export.epub") as book:
                names = book.namelist()
                self.assertEqual(names[0], "mimetype")
                self.assertEqual(book.getinfo("mimetype").compress_type, zipfile.ZIP_STORED)
                self.assertEqual(book.read("mimetype"), b"application/epub+zip")
                for name in names:
                    if name.endswith((".xhtml", ".opf", ".ncx", ".xml")):
                        xml.dom.minidom.parseString(book.read(name))
                opf = book.read("OEBPS/content.opf").decode("utf-8")
                self.assertIn("<dc:title>Chapter One</dc:title>", opf)
                chapter = book.read("OEBPS/chapter-1.xhtml").decode("utf-8")
                self.assertIn("<strong>lantern</strong>", chapter)
                self.assertIn("<h1>Chapter One</h1>", chapter)


if __name__ == "__main__":
    unittest.main()
