import io
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import docx
import PyPDF2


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


if __name__ == "__main__":
    unittest.main()
