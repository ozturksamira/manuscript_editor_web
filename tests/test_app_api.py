import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent


class FlaskApiIntegrationTest(unittest.TestCase):
    def test_json_import_matches_editor_contract(self):
        script = r'''
import json
import re
import os
import sys
sys.path.insert(0, os.environ["MM_ROOT"])
from app import app

client = app.test_client()
email = "integration-import@example.test"
password = "integration-password-123"

register = client.post("/auth", json={
    "action": "register",
    "email": email,
    "password": password,
})
assert register.status_code == 200, register.get_data(as_text=True)
assert "Expires=" in register.headers.get("Set-Cookie", ""), "keep me signed in is the default"
assert client.get("/").status_code == 302, "signed-in visitors skip the landing page"
assert client.get("/login").status_code == 302

short_client = app.test_client()
short_login = short_client.post("/auth", json={"action": "login", "email": email, "password": password, "remember": False})
assert short_login.status_code == 200
assert "Expires=" not in short_login.headers.get("Set-Cookie", ""), "browser-session cookie without keep me signed in"

# Five wrong passwords lock an email for a while, account or not; the right
# password is refused too until the lock ends.
guesser = app.test_client()
for attempt in range(4):
    assert guesser.post("/auth", json={"action": "login", "email": email, "password": "wrong-guess"}).status_code == 401
locked = guesser.post("/auth", json={"action": "login", "email": email, "password": "wrong-guess"})
assert locked.status_code == 429 and locked.headers.get("Retry-After") == "900", locked.get_data(as_text=True)
assert guesser.post("/auth", json={"action": "login", "email": email, "password": password}).status_code == 429
for attempt in range(5):
    nobody = guesser.post("/auth", json={"action": "login", "email": "nobody@example.test", "password": "x" * 10})
assert nobody.status_code == 429, "unknown emails lock the same way, revealing nothing"
from app import LoginAttempt, get_db, sha256_hex
lock_db = get_db()
lock_db.query(LoginAttempt).delete()
lock_db.commit()
lock_db.close()
assert guesser.post("/auth", json={"action": "login", "email": email, "password": password}).status_code == 200

# Sign out everywhere else: the other browser is turned away, this one stays.
assert short_client.get("/api/account").status_code == 200
assert client.post("/api/account/sign-out-others", headers={"Origin": "https://evil.example"}).status_code == 403
assert client.post("/api/account/sign-out-others").status_code == 200
assert short_client.get("/api/account").status_code == 401, "other sessions are signed out"
assert client.get("/api/account").status_code == 200, "this session stays signed in"

response = client.post("/api/projects/import", json={
    "filename": "chapter-one.txt",
    "title": "Chapter One",
    "content": "<h1>Chapter One</h1><p>Imported text.</p>",
})
assert response.status_code == 201, response.get_data(as_text=True)
project = response.get_json()["project"]
assert project["title"] == "Chapter One"
assert project["source_filename"] == "chapter-one.txt"
assert "Imported text." in project["content"]

project_id = project["id"]

# Search across every manuscript, with chapter context and quote folding.
book_one = client.post("/api/projects/import", json={"filename": "b1.txt", "title": "Book One", "content": "<h1>Chapter One</h1><p>Mara's eyes were grey as the sea.</p><h1>Chapter Two</h1><p>Her grey eyes narrowed. Grey, grey, grey.</p>"}).get_json()["project"]
found = client.get("/api/search", query_string={"q": "mara’s eyes"}).get_json()
assert [r["title"] for r in found["results"]] == ["Book One"], found
assert found["results"][0]["snippets"][0] == {"before": "", "match": "Mara's eyes", "after": " were grey as the sea.", "chapter": "Chapter One"}, found
greys = client.get("/api/search?q=grey").get_json()["results"][0]
assert greys["count"] == 5 and len(greys["snippets"]) == 3 and greys["snippets"][1]["chapter"] == "Chapter Two", greys
assert client.get("/api/search?q=g").get_json()["results"] == []
client.delete(f"/api/projects/{book_one['id']}")

# A save based on an older version is refused unless forced.
first = client.post(f"/api/projects/{project_id}", json={"content": "<p>Tab A</p>", "base_updated_at": project["updated_at"]})
assert first.status_code == 200, first.get_data(as_text=True)
stale = client.post(f"/api/projects/{project_id}", json={"content": "<p>Tab B</p>", "base_updated_at": "2000-01-01T00:00:00"})
assert stale.status_code == 409 and stale.get_json()["conflict"] is True
forced = client.post(f"/api/projects/{project_id}", json={"content": project["content"], "base_updated_at": "2000-01-01T00:00:00", "force": True})
assert forced.status_code == 200
for fmt, expected_type in [
    ("txt", "text/plain"),
    ("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ("pdf", "application/pdf"),
    ("md", "text/markdown"),
    ("epub", "application/epub+zip"),
]:
    exported = client.get(f"/api/projects/{project_id}/export/{fmt}")
    assert exported.status_code == 200, exported.get_data(as_text=True)
    assert exported.content_type.startswith(expected_type), exported.content_type
    assert exported.data, fmt
    assert exported.headers.get("Content-Disposition", "").startswith("attachment;"), exported.headers

duplicate = client.post(f"/api/projects/{project_id}/duplicate")
assert duplicate.status_code == 201, duplicate.get_data(as_text=True)
copy = duplicate.get_json()["project"]
assert copy["title"] == "Chapter One (copy)"
assert "Imported text." in copy["content"]
assert copy["id"] != project_id

submission = client.get(f"/api/projects/{project_id}/export/pdf?style=submission&author=Jane%20Writer")
assert submission.status_code == 200, submission.get_data(as_text=True)
assert "submission.pdf" in submission.headers.get("Content-Disposition", "")
assert submission.data.startswith(b"%PDF")
submission_docx = client.get(f"/api/projects/{project_id}/export/docx?style=submission&author=Jane%20Writer")
assert submission_docx.status_code == 200, submission_docx.get_data(as_text=True)
assert "submission.docx" in submission_docx.headers.get("Content-Disposition", "")
import docx as _docx, io as _io
_doc = _docx.Document(_io.BytesIO(submission_docx.data))
assert _doc.paragraphs[0].text.startswith("Jane Writer\tAbout"), _doc.paragraphs[0].text
assert _doc.paragraphs[-1].text == "END"
assert _doc.sections[0].header.paragraphs[0].text.startswith("Writer / ")

snap = client.post(f"/api/projects/{project_id}/snapshots", json={"label": "First draft", "content": "<p>Hello there world</p><script>x</script>"})
assert snap.status_code == 201, snap.get_data(as_text=True)
snap = snap.get_json()["snapshot"]
assert snap["label"] == "First draft" and snap["word_count"] == 3 and "content" not in snap
listed = client.get(f"/api/projects/{project_id}/snapshots").get_json()["snapshots"]
assert [s["label"] for s in listed] == ["First draft"], listed
fetched = client.get(f"/api/projects/{project_id}/snapshots/{snap['id']}").get_json()["snapshot"]
assert "<script" not in fetched["content"] and "Hello there world" in fetched["content"], fetched
for i in range(31):
    client.post(f"/api/projects/{project_id}/snapshots", json={"label": f"Auto {i}", "content": f"<p>v{i}</p>"})
listed = client.get(f"/api/projects/{project_id}/snapshots").get_json()["snapshots"]
assert len(listed) == 30 and listed[0]["label"] == "Auto 30", [s["label"] for s in listed][:3]
assert client.delete(f"/api/projects/{project_id}/snapshots/{listed[0]['id']}").status_code == 200
assert client.get(f"/api/projects/{project_id}/snapshots/{listed[0]['id']}").status_code == 404
assert client.get("/api/projects/99999/snapshots").status_code == 404

listed = client.get("/api/projects").get_json()["projects"]
assert all(isinstance(item.get("word_count"), int) for item in listed), listed
assert any(item["word_count"] >= 3 for item in listed), listed

assert client.get(f"/api/projects/{project_id}/notes").get_json()["notes"] == {"comments": [], "notebook": "", "statuses": {}, "synopses": {}, "cast": {"notes": {}, "hidden": [], "added": []}, "cuts": [], "chapters": {}, "bible": [], "activity": {}, "structure": {"template": "", "basis": "current", "notes": {}}, "pitch": {"logline": "", "query": "", "synopsis": "", "comps": "", "bio": ""}}
saved = client.put(f"/api/projects/{project_id}/notes", json={"notes": {"notebook": "Mara is left-handed.", "comments": [{"id": "c1", "quote": "lantern", "text": "Brass or iron?", "evil": 1}, {"id": "", "quote": "x"}]}})
assert saved.status_code == 200, saved.get_data(as_text=True)
notes = client.get(f"/api/projects/{project_id}/notes").get_json()["notes"]
assert notes["notebook"] == "Mara is left-handed."
assert [(c["id"], c["quote"], c["text"], c["resolved"], "evil" in c) for c in notes["comments"]] == [("c1", "lantern", "Brass or iron?", False, False)], notes
client.put(f"/api/projects/{project_id}/notes", json={"notes": {"notebook": "x", "comments": [], "statuses": {"Chapter One": "done", "": "draft"}, "synopses": {"Chapter One": "Mara finds the lantern.", "Long": "y" * 900}, "cast": {"notes": {"Mara": "Left-handed."}, "hidden": ["Monday", 7, ""], "added": ["The Ferryman"], "extra": 1}}})
synced = client.get(f"/api/projects/{project_id}/notes").get_json()["notes"]
assert synced["statuses"] == {"Chapter One": "done"}, synced
assert synced["synopses"]["Chapter One"] == "Mara finds the lantern."
assert len(synced["synopses"]["Long"]) == 400
assert synced["cast"] == {"notes": {"Mara": "Left-handed."}, "hidden": ["Monday", "7"], "added": ["The Ferryman"]}, synced
client.put(f"/api/projects/{project_id}/notes", json={"notes": {"cuts": [{"id": "k1", "text": "A darling.", "chapter": "Chapter One", "created_at": "2026-01-01", "junk": 1}, {"id": "k2", "text": ""}]}})
assert client.get(f"/api/projects/{project_id}/notes").get_json()["notes"]["cuts"] == [{"id": "k1", "text": "A darling.", "chapter": "Chapter One", "created_at": "2026-01-01"}]
client.put(f"/api/projects/{project_id}/notes", json={"notes": {"pitch": {"logline": "A keeper finds a lantern.", "query": "q" * 9000, "evil": "x"}}})
pitch_back = client.get(f"/api/projects/{project_id}/notes").get_json()["notes"]["pitch"]
client.put(f"/api/projects/{project_id}/notes", json={"notes": {"chapters": {"Chapter One": {"pov": "Mara", "when": "Day 1", "x": 1}, "Chapter Two": {"pov": ""}, "": {"pov": "Z"}}}})
assert client.get(f"/api/projects/{project_id}/notes").get_json()["notes"]["chapters"] == {"Chapter One": {"pov": "Mara", "when": "Day 1"}}
client.put(f"/api/projects/{project_id}/notes", json={"notes": {"bible": [{"id": "b1", "name": " Saltmarsh ", "kind": "place", "aliases": "the Marsh", "notes": "Fog.", "x": 1}, {"id": "b2", "name": "Oath", "kind": "spell"}, {"id": "", "name": "No id"}, {"id": "b3", "name": ""}]}})
assert client.get(f"/api/projects/{project_id}/notes").get_json()["notes"]["bible"] == [{"id": "b1", "name": "Saltmarsh", "kind": "place", "aliases": "the Marsh", "notes": "Fog."}, {"id": "b2", "name": "Oath", "kind": "other", "aliases": "", "notes": ""}]
client.put(f"/api/projects/{project_id}/notes", json={"notes": {"structure": {"template": "hero", "basis": "target", "notes": {"midpoint": "She sees the drowned.", "Bad Key": "x", "empty": ""}}}})
assert client.get(f"/api/projects/{project_id}/notes").get_json()["notes"]["structure"] == {"template": "hero", "basis": "target", "notes": {"midpoint": "She sees the drowned."}}
client.put(f"/api/projects/{project_id}/notes", json={"notes": {"activity": {"2026-12-01": {"start": 100, "last": 350.6, "first": 1, "at": 2, "extra": 1}, "bad-key": {"start": 1}, "2026-12-02": "x", "2026-12-03": {"start": -5, "last": "9"}}}})
assert client.get(f"/api/projects/{project_id}/notes").get_json()["notes"]["activity"] == {"2026-12-03": {"start": 0, "last": 9, "first": 0, "at": 0}, "2026-12-01": {"start": 100, "last": 351, "first": 1, "at": 2}}
# The projects list carries recent days from the synced log for the cards.
listed = next(item for item in client.get("/api/projects").get_json()["projects"] if item["id"] == project_id)
assert listed["recent_activity"] == {"2026-12-03": 9, "2026-12-01": 251}, listed["recent_activity"]
client.put(f"/api/projects/{project_id}/notes", json={"notes": {"structure": {"template": "nonsense"}}})
assert client.get(f"/api/projects/{project_id}/notes").get_json()["notes"]["structure"] == {"template": "", "basis": "current", "notes": {}}
assert sorted(pitch_back) == ["bio", "comps", "logline", "query", "synopsis"] and pitch_back["logline"] == "A keeper finds a lantern." and len(pitch_back["query"]) == 8000
assert client.get("/api/projects/99999/notes").status_code == 404

# Beta readers: personal invitations, one device each. The old open share
# link is gone.
assert client.post(f"/api/projects/{project_id}/share").status_code == 410
assert client.get(f"/api/projects/{project_id}/readers").get_json()["readers"] == []
assert client.post(f"/api/projects/{project_id}/readers", json={"name": "  "}).status_code == 400
created = client.post(f"/api/projects/{project_id}/readers", json={"name": "Priya", "days": 30})
assert created.status_code == 201, created.get_data(as_text=True)
invite = created.get_json()
token = invite["url"].rsplit("/", 1)[1]
assert len(token) == 24 and invite["reader"]["name"] == "Priya" and invite["reader"]["expires_at"] and not invite["reader"]["claimed"], invite
assert "token" not in json.dumps(client.get(f"/api/projects/{project_id}/readers").get_json()), "tokens are never sent back"
second = client.post(f"/api/projects/{project_id}/readers", json={"name": "Sam"}).get_json()
second_token = second["url"].rsplit("/", 1)[1]
assert second["reader"]["expires_at"] is None
before_share = client.get(f"/api/projects/{project_id}").get_json()["project"]["content"]
client.post(f"/api/projects/{project_id}", json={"content": '<h1>Chapter One</h1><p onclick="steal()">The <em>lantern</em> swung.<script>alert(1)</script><img src=x onerror="alert(2)"></p>', "force": True})
reader = app.test_client()
public = reader.get(f"/api/read/{token}")
assert public.status_code == 200, public.get_data(as_text=True)
for header, value in {"Cache-Control": "no-store, max-age=0", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer"}.items():
    assert public.headers.get(header) == value, (header, public.headers.get(header))
assert "HttpOnly" in public.headers.get("Set-Cookie", "") and "SameSite=Strict" in public.headers.get("Set-Cookie", "")
gate = public.get_json()
assert gate["agreement_needed"] and "html" not in gate and gate["reader"]["name"] == "Priya", gate
assert reader.post(f"/api/read/{token}/comments", json={"quote": "The lantern swung.", "text": "Early"}).status_code == 403, "no feedback before the agreement"
assert reader.post(f"/api/read/{token}/agree").status_code == 200
public = reader.get(f"/api/read/{token}")
marked = public.get_json()["html"]
assert re.sub("[\u200b\u200c\u2060]", "", marked) == "<h1>Chapter One</h1>\n<p>The <em>lantern</em> swung.</p>", marked
assert re.search("<p>The \u2060[\u200b\u200c]{16}\u2060<em>", marked), "paragraphs carry the reader's trace mark"
assert public.get_json()["reader"]["name"] == "Priya" and re.fullmatch(r"\d{4}-[0-9a-f]{6}", public.get_json()["reader"]["code"])
assert reader.get(f"/api/read/{token}").status_code == 200, "the same device reads again"
# Anyone else with the link is turned away, even with a made-up cookie.
thief = app.test_client()
assert thief.get(f"/api/read/{token}").status_code == 403
thief.set_cookie(f"mmr_{invite['reader']['id']}", "guess", path="/api/read/")
assert thief.get(f"/api/read/{token}").status_code == 403
assert thief.post(f"/api/read/{token}/comments", json={"quote": "The lantern swung.", "text": "Mine now"}).status_code == 403
warned = next(r for r in client.get(f"/api/projects/{project_id}/readers").get_json()["readers"] if r["name"] == "Priya")
assert warned["blocked_attempts"] == 3 and warned["last_blocked_at"], warned
read_page_response = reader.get(f"/read/{token}")
assert read_page_response.status_code == 200 and read_page_response.headers.get("X-Robots-Tag") == "noindex, nofollow, noarchive"
assert reader.get("/api/read/not-a-real-token-at-all").status_code == 404
assert reader.get(f"/api/projects/{project_id}/readers").status_code == 401
sent = reader.post(f"/api/read/{token}/comments", json={"name": "Someone Else", "quote": "The lantern swung.", "text": "Loved this image.\u0007"})
assert sent.status_code == 201, sent.get_data(as_text=True)
assert reader.post(f"/api/read/{token}/comments", json={"text": "  "}).status_code == 400
assert reader.post(f"/api/read/{token}/comments", json={"text": "x"}, headers={"Origin": "https://evil.example"}).status_code == 403
feedback = client.get(f"/api/projects/{project_id}/reader-comments").get_json()["comments"]
listed = [item for item in client.get("/api/projects").get_json()["projects"] if item["id"] == project_id][0]
assert listed["shared"] is True and listed["reader_feedback"] == 1, listed
assert [(c["reader_name"], c["quote"], c["text"], c["resolved"]) for c in feedback] == [("Priya", "The lantern swung.", "Loved this image.", False)], feedback
client.patch(f"/api/projects/{project_id}/reader-comments/{feedback[0]['id']}", json={"resolved": True})
assert client.get(f"/api/projects/{project_id}/reader-comments").get_json()["comments"][0]["resolved"] is True
client.delete(f"/api/projects/{project_id}/reader-comments/{feedback[0]['id']}")
assert client.get(f"/api/projects/{project_id}/reader-comments").get_json()["comments"] == []
assert reader.post(f"/api/read/{token}/comments", json={"reaction": "slow", "quote": "The lantern swung."}).status_code == 201
assert reader.post(f"/api/read/{token}/comments", json={"reaction": "slow"}).status_code == 400
assert reader.post(f"/api/read/{token}/comments", json={"reaction": "meh", "quote": "x"}).status_code == 400
assert reader.post(f"/api/read/{token}/comments", json={"reaction": "loved", "quote": "Dawn.", "text": "Gorgeous."}).status_code == 201
reacted = client.get(f"/api/projects/{project_id}/reader-comments").get_json()
assert [(r["reaction"], r["quote"]) for r in reacted["reactions"]] == [("slow", "The lantern swung."), ("loved", "Dawn.")]
assert len(reacted["comments"]) == 1
# Progress is kept per invitation; a second reader on their own device.
sam = app.test_client()
assert reader.post(f"/api/read/{token}/progress", json={"chapter": 2, "chapters": 3}).status_code == 200
assert reader.post(f"/api/read/{token}/progress", json={"chapter": 1, "chapters": 3}).status_code == 200
assert sam.post(f"/api/read/{second_token}/agree").status_code == 200
assert sam.post(f"/api/read/{second_token}/progress", json={"chapter": 9, "chapters": 3, "finished": True}).status_code == 200
assert client.get(f"/api/projects/{project_id}/reader-comments").get_json()["progress"] == [{"furthest": 2, "chapters": 3, "finished": False}, {"furthest": 3, "chapters": 3, "finished": True}]
roster = client.get(f"/api/projects/{project_id}/readers").get_json()["readers"]
assert [(r["name"], r["claimed"], r["opens"], r["progress"]["furthest"]) for r in roster] == [("Priya", True, 2, 2), ("Sam", True, 0, 3)], roster
listed_readers = next(item for item in client.get("/api/projects").get_json()["projects"] if item["id"] == project_id)
assert (listed_readers["readers"], listed_readers["readers_finished"]) == (2, 1), listed_readers
# An invitation can share only the opening chapters; the rest is never sent.
saved_content = client.get(f"/api/projects/{project_id}").get_json()["project"]["content"]
client.post(f"/api/projects/{project_id}", json={"content": "<p>Epigraph.</p><h1>One</h1><p>First.</p><h1>Two</h1><p>Secret second.</p>", "force": True})
sample = client.post(f"/api/projects/{project_id}/readers", json={"name": "Agent", "chapters": 1}).get_json()
assert sample["reader"]["chapter_limit"] == 1, sample
agent = app.test_client()
sample_token = sample["url"].rsplit("/", 1)[1]
agent.get(f"/api/read/{sample_token}")
agent.post(f"/api/read/{sample_token}/agree")
sampled = agent.get(f"/api/read/{sample_token}").get_json()
assert sampled["partial"] and "First." in sampled["html"] and "Epigraph" in sampled["html"], sampled
assert "Secret" not in sampled["html"] and "Two" not in sampled["html"], "later chapters are never sent"
# The author's preview: the reader page's data, marked as a preview, for the owner only.
previewed = client.get(f"/api/projects/{project_id}/reader-preview")
assert previewed.status_code == 200 and previewed.get_json()["preview"] and "Secret second." in previewed.get_json()["html"], previewed.get_data(as_text=True)
assert previewed.headers.get("Cache-Control") == "no-store, max-age=0"
assert agent.get(f"/api/projects/{project_id}/reader-preview").status_code in (401, 302), "readers can't use the author's preview"
assert client.get(f"/read/preview/{project_id}").status_code == 200
# Pausing stops a reader (or everyone) without removing them.
assert client.patch(f"/api/projects/{project_id}/readers/{sample['reader']['id']}", json={"paused": "yes"}).status_code == 400
assert client.patch(f"/api/projects/{project_id}/readers/{sample['reader']['id']}", json={"paused": True}).status_code == 200
assert agent.get(f"/api/read/{sample_token}").status_code == 423
assert client.patch(f"/api/projects/{project_id}/readers/99999", json={"paused": True}).status_code == 404
assert client.patch(f"/api/projects/{project_id}/readers", json={"paused": False}).status_code == 200
assert agent.get(f"/api/read/{sample_token}").status_code == 200
client.delete(f"/api/projects/{project_id}/readers/{sample['reader']['id']}")
client.post(f"/api/projects/{project_id}", json={"content": saved_content, "force": True})
assert client.delete(f"/api/projects/{project_id}/reader-reactions").status_code == 200
assert client.get(f"/api/projects/{project_id}/reader-comments").get_json()["reactions"] == []
assert client.get(f"/api/projects/{project_id}/reader-comments").get_json()["progress"] == []
for c in reacted["comments"]:
    client.delete(f"/api/projects/{project_id}/reader-comments/{c['id']}")
# A new link: the old one stops working, and the next device claims the new one.
renewed = client.post(f"/api/projects/{project_id}/readers/{invite['reader']['id']}/link").get_json()
new_token = renewed["url"].rsplit("/", 1)[1]
assert new_token != token and renewed["reader"]["claimed"] is False
assert reader.get(f"/api/read/{token}").status_code == 404
assert thief.get(f"/api/read/{new_token}").status_code == 200
assert reader.get(f"/api/read/{new_token}").status_code == 403
# Removing a reader withdraws the invitation.
assert client.delete(f"/api/projects/{project_id}/readers/{invite['reader']['id']}").get_json()["status"] == "removed"
assert thief.get(f"/api/read/{new_token}").status_code == 404
assert thief.post(f"/api/read/{new_token}/comments", json={"text": "late"}).status_code == 404
assert [r["name"] for r in client.get(f"/api/projects/{project_id}/readers").get_json()["readers"]] == ["Sam"]
client.delete(f"/api/projects/{project_id}/readers/{second['reader']['id']}")
client.post(f"/api/projects/{project_id}", json={"content": before_share, "force": True})

html_export = client.get(f"/api/projects/{project_id}/export/html")
assert html_export.status_code == 400, html_export.get_data(as_text=True)
assert "docx, epub, md, pdf, or txt" in html_export.get_json()["error"]

unsupported_import = client.post("/api/projects/import", json={
    "filename": "chapter.html",
    "title": "Unsupported",
    "content": "<p>Should not import</p>",
})
assert unsupported_import.status_code == 400, unsupported_import.get_data(as_text=True)

account = client.get("/api/account")
assert account.status_code == 200, account.get_data(as_text=True)
assert account.get_json() == {"email": email}

for script in ["/analysis.js", "/editor-tools.js", "/editor-extras.js", "/style-check.js", "/thesaurus.js", "/theme.js", "/writing-tools.js"]:
    served = client.get(script)
    assert served.status_code == 200, script
    assert "javascript" in served.headers["Content-Type"], (script, served.headers["Content-Type"])
    assert not served.get_data(as_text=True).lstrip().startswith("<"), script
    served.close()
assert client.get("/app.py").status_code == 404
assert client.get("/../app.py").status_code == 404
assert client.get("/editor.html.bak").status_code == 404

delete = client.post("/api/account/delete", json={
    "password": password,
    "confirmation": "DELETE",
})
assert delete.status_code == 200, delete.get_data(as_text=True)
'''
        with tempfile.TemporaryDirectory() as directory:
            env = os.environ.copy()
            env.pop("DATABASE_URL", None)
            env["MM_DB_PATH"] = str(Path(directory) / "integration.db")
            env["MM_ROOT"] = str(ROOT)
            result = subprocess.run(
                [sys.executable, "-c", script],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                timeout=30,
            )
            self.assertEqual(
                result.returncode,
                0,
                result.stdout + "\n" + result.stderr,
            )


if __name__ == "__main__":
    unittest.main()
