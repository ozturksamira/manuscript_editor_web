import hashlib
import io
import json
import os
import re
import zipfile
from datetime import datetime, timedelta, timezone
from functools import wraps
from html import escape
from html.parser import HTMLParser
from pathlib import Path

from lxml import etree
import docx
import PyPDF2
from flask import (
    Flask,
    jsonify,
    make_response,
    redirect,
    request,
    abort,
    send_file,
    send_from_directory,
    session,
    url_for,
)
from sqlalchemy import (
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    create_engine,
    func,
    inspect,
    select,
    text as sql_text,
)
from sqlalchemy.orm import declarative_base, relationship, sessionmaker
from werkzeug.security import check_password_hash, generate_password_hash
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

import secrets

from export_formats import html_to_epub, html_to_markdown, html_to_submission_docx, html_to_submission_pdf, reader_html


app = Flask(__name__)
PUBLIC_DIR = Path(__file__).resolve().parent / "public"


def frontend_page(filename):
    return send_file(PUBLIC_DIR / filename)

IS_RENDER = os.environ.get("RENDER", "").strip().lower() == "true"
SECRET_KEY = os.environ.get("SECRET_KEY", "").strip()
if IS_RENDER and not SECRET_KEY:
    raise RuntimeError("SECRET_KEY must be configured in Render.")
app.secret_key = SECRET_KEY or "dev-only-change-me"

DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()
if IS_RENDER and not DATABASE_URL:
    raise RuntimeError(
        "DATABASE_URL must be configured in Render. Refusing ephemeral SQLite storage "
        "because it would lose accounts and manuscripts on redeploy."
    )
if DATABASE_URL:
    if DATABASE_URL.startswith("postgres://"):
        DATABASE_URL = "postgresql+psycopg://" + DATABASE_URL[len("postgres://"):]
    elif DATABASE_URL.startswith("postgresql://") and "+psycopg" not in DATABASE_URL:
        DATABASE_URL = DATABASE_URL.replace("postgresql://", "postgresql+psycopg://", 1)
else:
    DB_PATH = os.environ.get(
        "MM_DB_PATH",
        os.path.join(app.instance_path, "magnolia_margin.db"),
    )
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    DATABASE_URL = "sqlite:///" + DB_PATH

engine_kwargs = {"pool_pre_ping": True}
if DATABASE_URL.startswith("sqlite:"):
    engine_kwargs["connect_args"] = {"check_same_thread": False}

engine = create_engine(DATABASE_URL, **engine_kwargs)
SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)
Base = declarative_base()

# "Keep me signed in" keeps the session for 90 days, renewed on each request;
# otherwise the cookie lasts until the browser closes.
app.config.update(PERMANENT_SESSION_LIFETIME=timedelta(days=90), SESSION_REFRESH_EACH_REQUEST=True)

PROJECT_DOMAIN = os.environ.get("PROJECT_DOMAIN", "").strip().lower().rstrip(".")
PROJECT_SUBDOMAIN_PREFIX = os.environ.get("PROJECT_SUBDOMAIN_PREFIX", "").strip().lower()
if PROJECT_DOMAIN:
    app.config.update(
        SESSION_COOKIE_DOMAIN="." + PROJECT_DOMAIN,
        SESSION_COOKIE_SECURE=True,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
    )
else:
    app.config.update(
        SESSION_COOKIE_SECURE=IS_RENDER,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
    )


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    email = Column(String(320), nullable=False, unique=True, index=True)
    password_hash = Column(String(255), nullable=False)
    created_at = Column(DateTime, nullable=False, server_default=sql_text("CURRENT_TIMESTAMP"))
    # Sessions started before this (ms since the epoch) are turned away.
    sessions_after = Column(Integer, nullable=False, default=0, server_default="0")

    projects = relationship(
        "Project",
        back_populates="user",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class Project(Base):
    __tablename__ = "projects"
    __table_args__ = (
        UniqueConstraint("user_id", "slug", name="uq_project_user_slug"),
    )

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    title = Column(String(160), nullable=False)
    slug = Column(String(180), nullable=True)
    source_filename = Column(String(255), nullable=False, default="")
    content = Column(Text, nullable=False, default="")
    analysis_json = Column(Text, nullable=False, default="")
    created_at = Column(DateTime, nullable=False, server_default=sql_text("CURRENT_TIMESTAMP"))
    updated_at = Column(
        DateTime,
        nullable=False,
        server_default=sql_text("CURRENT_TIMESTAMP"),
    )

    user = relationship("User", back_populates="projects")
    snapshots = relationship("Snapshot", cascade="all, delete-orphan", passive_deletes=True)
    notes = relationship("ProjectNotes", cascade="all, delete-orphan", passive_deletes=True)
    shares = relationship("Share", cascade="all, delete-orphan", passive_deletes=True)
    invites = relationship("ReaderInvite", cascade="all, delete-orphan", passive_deletes=True)
    reader_comments = relationship("ReaderComment", cascade="all, delete-orphan", passive_deletes=True)
    reader_reactions = relationship("ReaderReaction", cascade="all, delete-orphan", passive_deletes=True)
    reader_progress = relationship("ReaderProgress", cascade="all, delete-orphan", passive_deletes=True)


class Snapshot(Base):
    """A named version of a project, kept on the account."""

    __tablename__ = "snapshots"

    id = Column(Integer, primary_key=True)
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    label = Column(String(120), nullable=False, default="")
    content = Column(Text, nullable=False, default="")
    word_count = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, nullable=False, default=lambda: datetime.utcnow())


MAX_SNAPSHOTS_PER_PROJECT = 30


class ProjectNotes(Base):
    """Comments anchored to passages, plus a free-form notebook, per project."""

    __tablename__ = "project_notes"

    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    data = Column(Text, nullable=False, default="{}")
    updated_at = Column(DateTime, nullable=False, default=lambda: datetime.utcnow())


class Share(Base):
    """A read-only link to a project for beta readers (one per project)."""

    __tablename__ = "shares"

    token = Column(String(64), primary_key=True)
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, unique=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, nullable=False, default=lambda: datetime.utcnow())


class LoginAttempt(Base):
    """Failed sign-ins per email (hashed), for a short lock after five."""

    __tablename__ = "login_attempts"

    email_hash = Column(String(64), primary_key=True)
    failures = Column(Integer, nullable=False, default=0)
    locked_until = Column(Integer, nullable=False, default=0)


class ReaderInvite(Base):
    """A personal invitation for one beta reader, working on one device.

    Only SHA-256 hashes of the link token and of the device secret are
    stored, so the database never holds a working link."""

    __tablename__ = "reader_invites"

    id = Column(Integer, primary_key=True)
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    name = Column(String(60), nullable=False)
    token_hash = Column(String(64), nullable=False, unique=True)
    device_hash = Column(String(64))
    created_at = Column(DateTime, nullable=False, default=lambda: datetime.utcnow())
    expires_at = Column(DateTime)
    last_seen_at = Column(DateTime)
    agreed_at = Column(DateTime)
    chapter_limit = Column(Integer, nullable=False, default=0)
    paused = Column(Integer, nullable=False, default=0)
    blocked_attempts = Column(Integer, nullable=False, default=0)
    last_blocked_at = Column(DateTime)
    opens = Column(Integer, nullable=False, default=0)


class ReaderComment(Base):
    """Feedback a reader left on a shared manuscript, private to the author."""

    __tablename__ = "reader_comments"

    id = Column(Integer, primary_key=True)
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    reader_name = Column(String(60), nullable=False, default="")
    quote = Column(Text, nullable=False, default="")
    prefix = Column(String(64), nullable=False, default="")
    suffix = Column(String(64), nullable=False, default="")
    text = Column(Text, nullable=False, default="")
    resolved = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, nullable=False, default=lambda: datetime.utcnow())


class ReaderReaction(Base):
    """A quick reaction a reader left on a passage of a shared manuscript."""

    __tablename__ = "reader_reactions"

    id = Column(Integer, primary_key=True)
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    reaction = Column(String(20), nullable=False)
    quote = Column(Text, nullable=False, default="")
    prefix = Column(String(64), nullable=False, default="")
    suffix = Column(String(64), nullable=False, default="")
    created_at = Column(DateTime, nullable=False, default=lambda: datetime.utcnow())


class ReaderProgress(Base):
    """How far one anonymous reader of a shared manuscript got."""

    __tablename__ = "reader_progress"

    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    reader_key = Column(String(64), primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    furthest = Column(Integer, nullable=False, default=0)
    chapters = Column(Integer, nullable=False, default=0)
    finished = Column(Integer, nullable=False, default=0)
    updated_at = Column(DateTime, nullable=False, default=lambda: datetime.utcnow())


MAX_READERS = 1000
READER_REACTIONS = {"loved", "funny", "gripping", "slow", "confused"}
MAX_READER_REACTIONS = 1000
MAX_READER_COMMENTS = 300
CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def clip(value, limit):
    return CONTROL_CHARS.sub("", "" if value is None else str(value))[:limit]


def reader_comment_payload(row):
    return {
        "id": row.id, "reader_name": row.reader_name, "quote": row.quote, "prefix": row.prefix, "suffix": row.suffix,
        "text": row.text, "resolved": bool(row.resolved), "created_at": row.created_at.isoformat() + "Z",
    }


LOGIN_FAILURES = 5
LOGIN_LOCK_MINUTES = 15
MAX_INVITES = 50
# Headers for everything a reader receives: never cached or indexed, never
# framed by another site, and no referrer that would leak the link.
READER_HEADERS = {
    "Cache-Control": "no-store, max-age=0",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
}

READER_PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"


def sha256_hex(value):
    return hashlib.sha256(str(value).encode("utf-8")).hexdigest()


def iso(value):
    return value.isoformat() + "Z" if value else None


def trace_mark(invite_id):
    """The invitation id in zero-width characters (see traceMark in the Worker)."""
    bits = format(invite_id & 0xFFFF, "016b")
    return "\u2060" + bits.replace("0", "\u200b").replace("1", "\u200c") + "\u2060"


def first_chapters(html, limit):
    """Only the first `limit` chapters (h1 sections); 0 means all. (html, partial)"""
    if not limit or limit <= 0:
        return html, False
    starts = [m.start() for m in re.finditer(r"<h1[\s>]", html or "", flags=re.I)]
    if len(starts) <= limit:
        return html, False
    return html[:starts[limit]], True


def fingerprint_html(html, invite_id):
    mark = trace_mark(invite_id)
    return re.sub(r"(<p(?:\s[^>]*)?>)([^<]+)", lambda m: m.group(1) + m.group(2).replace(" ", " " + mark, 1), html)


def invite_payload(row, progress=None):
    return {
        "id": row.id,
        "name": row.name,
        "created_at": iso(row.created_at),
        "expires_at": iso(row.expires_at),
        "expired": bool(row.expires_at and row.expires_at < datetime.utcnow()),
        "claimed": bool(row.device_hash),
        "last_seen_at": iso(row.last_seen_at),
        "opens": row.opens or 0,
        "agreed_at": iso(row.agreed_at),
        "chapter_limit": row.chapter_limit or 0,
        "paused": bool(row.paused),
        "blocked_attempts": row.blocked_attempts or 0,
        "last_blocked_at": iso(row.last_blocked_at),
        "progress": {"furthest": progress.furthest, "chapters": progress.chapters, "finished": bool(progress.finished)} if progress else None,
    }


def reader_access(db, token):
    """Check a reader's link and device: (invite, new_cookie, error, status).

    The first device to open an invitation claims it with a random secret
    in an HttpOnly cookie; any other device is turned away."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", token or ""):
        return None, None, "This invitation has been withdrawn or never existed.", 404
    invite = db.execute(select(ReaderInvite).where(ReaderInvite.token_hash == sha256_hex(token))).scalar_one_or_none()
    project = db.get(Project, invite.project_id) if invite else None
    if not invite or not project or project.user_id != invite.user_id:
        return None, None, "This invitation has been withdrawn or never existed.", 404
    if invite.expires_at and invite.expires_at < datetime.utcnow():
        return None, None, "This invitation has expired. Ask the author for a new one.", 410
    if invite.paused:
        return None, None, "The author has paused reading for now, perhaps while revising. Your place and notes are kept; try again later.", 423
    secret = request.cookies.get(f"mmr_{invite.id}", "")
    if not invite.device_hash:
        fresh = secrets.token_urlsafe(32)
        invite.device_hash = sha256_hex(fresh)
        db.commit()
        return invite, fresh, None, 200
    if not secret or not secrets.compare_digest(sha256_hex(secret), invite.device_hash):
        # Another device tried this link: the author sees it in the roster.
        invite.blocked_attempts = (invite.blocked_attempts or 0) + 1
        invite.last_blocked_at = datetime.utcnow()
        db.commit()
        return None, None, ("This invitation is already open on another device. Each invitation works on one device only, "
                            "so it can't be passed on. If you've changed device, ask the author for a new link."), 403
    return invite, None, None, 200


def reader_response(payload, status, invite=None, cookie=None):
    response = make_response(jsonify(payload), status)
    for key, value in READER_HEADERS.items():
        response.headers[key] = value
    if cookie and invite is not None:
        response.set_cookie(f"mmr_{invite.id}", cookie, max_age=31536000, path="/api/read/", httponly=True, samesite="Strict", secure=request.is_secure)
    return response


def share_payload(row):
    if row is None:
        return None
    return {"token": row.token, "url": request.host_url.rstrip("/") + "/read/" + row.token, "created_at": row.created_at.isoformat() + "Z"}


STRUCTURE_TEMPLATES = {"three-act", "fifteen-beat", "hero", "seven-point"}
BIBLE_KINDS = {"place", "object", "term", "group", "event", "other"}


def clean_notes(source):
    """Mirror of cleanNotes in src/index.js: keep only known, bounded fields."""
    source = source if isinstance(source, dict) else {}

    def text(value, limit):
        return ("" if value is None else str(value))[:limit]

    comments = []
    for item in (source.get("comments") if isinstance(source.get("comments"), list) else [])[:500]:
        item = item if isinstance(item, dict) else {}
        comment = {
            "id": text(item.get("id"), 40),
            "quote": text(item.get("quote"), 500),
            "prefix": text(item.get("prefix"), 64),
            "suffix": text(item.get("suffix"), 64),
            "text": text(item.get("text"), 2000),
            "created_at": text(item.get("created_at"), 40),
            "resolved": bool(item.get("resolved")),
        }
        if comment["id"] and comment["quote"]:
            comments.append(comment)
    def text_map(value, max_entries, max_key, max_value):
        out = {}
        if not isinstance(value, dict):
            return out
        for key, item in list(value.items())[:max_entries]:
            clean_key, clean_value = text(key, max_key), text(item, max_value)
            if clean_key and clean_value:
                out[clean_key] = clean_value
        return out

    def text_list(value, max_entries, max_length):
        items = value if isinstance(value, list) else []
        return [entry for entry in (text(item, max_length) for item in items[:max_entries]) if entry]

    cast = source.get("cast") if isinstance(source.get("cast"), dict) else {}
    pitch = source.get("pitch") if isinstance(source.get("pitch"), dict) else {}
    structure = source.get("structure") if isinstance(source.get("structure"), dict) else {}
    def whole(value, maximum):
        try:
            return max(0, min(maximum, round(float(value))))
        except (TypeError, ValueError):
            return 0
    raw_activity = source.get("activity") if isinstance(source.get("activity"), dict) else {}
    activity = {
        key: {"start": whole(item.get("start"), 10**8), "last": whole(item.get("last"), 10**8), "first": whole(item.get("first"), 10**13), "at": whole(item.get("at"), 10**13)}
        for key, item in sorted(
            ((k, v) for k, v in raw_activity.items() if isinstance(k, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", k) and isinstance(v, dict)),
            reverse=True,
        )[:400]
    }
    bible = []
    for item in (source.get("bible") if isinstance(source.get("bible"), list) else [])[:300]:
        item = item if isinstance(item, dict) else {}
        entry = {
            "id": text(item.get("id"), 40), "name": text(item.get("name"), 80).strip(),
            "kind": item.get("kind") if item.get("kind") in BIBLE_KINDS else "other",
            "aliases": text(item.get("aliases"), 200), "notes": text(item.get("notes"), 4000),
        }
        if entry["id"] and entry["name"]:
            bible.append(entry)
    chapters = {}
    raw_chapters = source.get("chapters") if isinstance(source.get("chapters"), dict) else {}
    for key, item in list(raw_chapters.items())[:500]:
        item = item if isinstance(item, dict) else {}
        clean_key = text(key, 200)
        meta = {"pov": text(item.get("pov"), 60), "when": text(item.get("when"), 80)}
        if clean_key and (meta["pov"] or meta["when"]):
            chapters[clean_key] = meta
    cuts = []
    for item in (source.get("cuts") if isinstance(source.get("cuts"), list) else [])[:200]:
        item = item if isinstance(item, dict) else {}
        cut = {
            "id": text(item.get("id"), 40),
            "text": text(item.get("text"), 20000),
            "chapter": text(item.get("chapter"), 200),
            "created_at": text(item.get("created_at"), 40),
        }
        if cut["id"] and cut["text"]:
            cuts.append(cut)
    return {
        "comments": comments,
        "notebook": text(source.get("notebook"), 100000),
        "statuses": text_map(source.get("statuses"), 500, 200, 20),
        "synopses": text_map(source.get("synopses"), 500, 200, 400),
        "cast": {
            "notes": text_map(cast.get("notes"), 300, 60, 2000),
            "hidden": text_list(cast.get("hidden"), 300, 60),
            "added": text_list(cast.get("added"), 300, 60),
        },
        "cuts": cuts,
        "chapters": chapters,
        "bible": bible,
        "activity": activity,
        "structure": {
            "template": structure.get("template") if structure.get("template") in STRUCTURE_TEMPLATES else "",
            "basis": "target" if structure.get("basis") == "target" else "current",
            "notes": {
                text(key, 40): text(value, 600)
                for key, value in list((structure.get("notes") if isinstance(structure.get("notes"), dict) else {}).items())[:60]
                if re.fullmatch(r"[a-z0-9-]+", text(key, 40)) and text(value, 600)
            },
        },
        "pitch": {key: text(pitch.get(key), limit) for key, limit in (("logline", 600), ("query", 8000), ("synopsis", 20000), ("comps", 2000), ("bio", 3000))},
    }


ALLOWED_HTML_TAGS = {
    "p", "div", "h1", "h2", "h3", "h4", "h5", "h6",
    "strong", "b", "em", "i", "u", "s", "strike", "br",
    "blockquote", "ul", "ol", "li", "a", "hr", "span", "mark",
}
BLOCK_TAGS = {
    "p", "div", "h1", "h2", "h3", "h4", "h5", "h6",
    "blockquote", "li", "hr",
}
WORD_RE = re.compile(r"\b[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?\b")
WORD_COUNT_RE = re.compile(r"\b[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?\b")
SENTENCE_RE = re.compile(r"[^.!?\n]+(?:[.!?]+|$)")
PASSIVE_AUX_RE = re.compile(
    r"\b(?:am|is|are|was|were|be|been|being)\b"
    r"(?:\s+(?:not|never|already|still|just|quickly|slowly|suddenly|"
    r"clearly|completely|immediately|possibly|probably|often|usually|"
    r"nearly|almost|finally)){0,3}\s+"
    r"(?P<participle>[A-Za-z][A-Za-z'’-]*)\b",
    re.IGNORECASE,
)
GET_PASSIVE_RE = re.compile(
    r"\b(?:get|gets|got|getting|gotten)\b"
    r"(?:\s+(?:not|never|already|still|just|quickly|slowly|suddenly)){0,2}\s+"
    r"(?P<participle>[A-Za-z][A-Za-z'’-]*)\b",
    re.IGNORECASE,
)
IRREGULAR_PARTICIPLES = {
    "arisen", "awoken", "been", "begun", "bitten", "blown", "born", "bought",
    "bound", "broken", "brought", "built", "burnt", "caught", "chosen", "come",
    "cost", "cut", "dealt", "done", "drawn", "driven", "eaten", "fallen", "felt",
    "fought", "found", "flown", "forgiven", "forgotten", "frozen", "given", "gone",
    "grown", "heard", "held", "hidden", "hit", "hurt", "kept", "known", "laid",
    "led", "left", "lent", "let", "lost", "made", "meant", "met", "paid", "put",
    "read", "ridden", "run", "said", "seen", "sent", "set", "shaken", "shown",
    "shut", "sung", "sold", "spent", "spoken", "stood", "stolen", "stuck",
    "struck", "sworn", "swum", "taken", "taught", "torn", "told", "thought",
    "thrown", "understood", "woken", "won", "worn", "written",
}
AUXILIARY_WORDS = {
    "am", "is", "are", "was", "were", "be", "being", "been",
    "have", "has", "had", "having",
    "do", "does", "did",
    "can", "could", "may", "might", "must", "shall", "should",
    "will", "would",
    "ought", "need", "dare", "used",
}
PRONOUNS = {
    "i", "me", "my", "myself", "you", "your", "yourself", "yours",
    "he", "him", "his", "himself", "she", "her", "hers", "herself",
    "it", "its", "itself", "we", "us", "our", "ourselves",
    "they", "them", "their", "theirs", "themselves",
    "who", "whom", "whose", "which", "that", "this", "these", "those",
}
PREPOSITIONS = {
    "about", "above", "across", "after", "against", "along", "among", "around",
    "at", "before", "behind", "below", "beneath", "beside", "between", "beyond",
    "by", "down", "during", "except", "for", "from", "in", "inside", "into",
    "like", "near", "of", "off", "on", "onto", "out", "outside", "over",
    "past", "through", "throughout", "to", "toward", "under", "underneath",
    "until", "up", "upon", "with", "within", "without",
}
CONJUNCTIONS = {
    "and", "but", "or", "nor", "for", "yet", "so", "although", "because",
    "since", "unless", "until", "while", "whereas",
}
CONTRACTION_STOP_WORDS = {
    "i'm", "i’ve", "i'll", "i’d",
    "you're", "you’ve", "you'll", "you’d",
    "he's", "he’ll", "he’d",
    "she's", "she’ll", "she’d",
    "it's", "it’ll", "it’d",
    "we're", "we’ve", "we'll", "we’d",
    "they're", "they’ve", "they'll", "they’d",
    "who's", "who’ll", "who’d",
    "that's", "that’ll", "that’d",
    "can't", "couldn't", "won't", "wouldn't", "shouldn't", "shan't",
    "isn't", "aren't", "wasn't", "weren't", "ain't",
    "haven't", "hasn't", "hadn't",
    "don't", "doesn't", "didn't",
    "can't", "could've", "couldn’t", "would've", "wouldn’t",
    "should've", "shouldn’t", "might've", "mightn’t", "must've", "mustn’t",
    "needn't", "daren't", "oughtn't", "usedn't",
    "cannot",
}
COMMON_GRAMMAR_WORDS = {
    "a", "an", "the", "and", "but", "or", "nor", "so", "yet", "as", "if", "then", "than",
    "not", "no", "yes", "back", "away", "very", "just", "also", "too", "still", "already",
    "again", "ever", "never", "now", "here", "there", "when", "where", "why", "how",
    "what", "who", "whom", "which", "this", "that", "these", "those", "some", "any",
    "all", "each", "every", "both", "either", "neither", "more", "most", "less", "least",
    "much", "many", "few", "little", "own", "same", "such",
}
STOP_WORDS = PRONOUNS | PREPOSITIONS | CONJUNCTIONS | AUXILIARY_WORDS | CONTRACTION_STOP_WORDS | COMMON_GRAMMAR_WORDS
COMMON_CAPITALIZED_WORDS = {
    "river", "house", "chapter", "book", "room", "door", "road", "street", "city", "town", "village",
    "country", "world", "earth", "sun", "moon", "sky", "sea", "ocean", "mountain", "hill", "forest",
    "garden", "church", "school", "university", "hospital", "office", "hotel", "king", "queen",
    "prince", "princess", "captain", "general", "president", "mother", "father", "brother", "sister",
    "friend", "stranger", "man", "woman", "child", "children", "boy", "girl", "doctor", "teacher",
    "writer", "author", "soldier", "officer", "police", "letter", "story", "page", "scene", "day",
    "night", "morning", "evening", "summer", "winter", "spring", "autumn", "monday", "tuesday",
    "wednesday", "thursday", "friday", "saturday", "sunday", "january", "february", "march", "april",
    "may", "june", "july", "august", "september", "october", "november", "december",
}
COMMON_PROPER_NAMES = {
    "john", "mary", "james", "robert", "michael", "william", "david", "richard", "thomas", "charles",
    "joseph", "daniel", "matthew", "anthony", "mark", "paul", "steven", "andrew", "joshua", "george",
    "kevin", "brian", "edward", "ronald", "timothy", "jason", "jeffrey", "ryan", "jacob", "gary",
    "nicholas", "eric", "jonathan", "stephen", "larry", "justin", "scott", "brandon", "benjamin",
    "samuel", "gregory", "alexander", "patrick", "frank", "raymond", "jack", "dennis", "jerry",
    "tyler", "aaron", "henry", "adam", "douglas", "nathan", "peter", "zachary", "kyle", "walter",
    "harold", "jeremy", "ethan", "carl", "keith", "roger", "gerald", "christian", "terry", "sean",
    "arthur", "austin", "noah", "jesse", "albert", "bryan", "bruce", "jordan", "dylan", "alan",
    "ralph", "gabriel", "roy", "wayne", "eugene", "logan", "randy", "louis", "russell", "vincent",
    "philip", "bobby", "johnny", "bradley", "mason", "lucas", "patricia", "jennifer", "linda",
    "elizabeth", "barbara", "susan", "jessica", "sarah", "karen", "nancy", "lisa", "margaret",
    "betty", "sandra", "ashley", "kimberly", "donna", "emily", "michelle", "carol", "amanda",
    "melissa", "deborah", "stephanie", "rebecca", "laura", "sharon", "cynthia", "kathleen", "amy",
    "shirley", "anna", "angela", "ruth", "brenda", "pamela", "nicole", "katherine", "samantha",
    "christine", "emma", "catherine", "debra", "virginia", "rachel", "carolyn", "janet",
}
EVENT_VERBS = {
    "arrive", "arrived", "attack", "attacked", "avoid", "avoided", "break", "broke",
    "burst", "build", "built", "call", "called", "catch", "caught", "change", "changed",
    "chase", "chased", "choose", "chose", "close", "closed", "crash", "crashed",
    "cry", "cried", "cut", "cutting", "die", "died", "discover", "discovered",
    "drag", "dragged", "drive", "drove", "escape", "escaped", "enter", "entered",
    "explode", "exploded", "fall", "fell", "fight", "fought", "find", "found",
    "flee", "fled", "grab", "grabbed", "hit", "hold", "held", "jump", "jumped",
    "kick", "kicked", "kill", "killed", "leave", "left", "lose", "lost", "open", "opened",
    "pull", "pulled", "push", "pushed", "reach", "reached", "raise", "raised",
    "react", "reacted", "run", "ran", "rush", "rushed", "scream", "screamed",
    "search", "searched", "see", "saw", "send", "sent", "shake", "shook", "shoot",
    "shot", "shout", "shouted", "slam", "slammed", "slip", "slipped", "smash",
    "smashed", "sprint", "sprinted", "stand", "stood", "start", "started",
    "stop", "stopped", "strike", "struck", "survive", "survived", "take", "took",
    "throw", "threw", "turn", "turned", "wake", "woke", "walk", "walked",
    "warn", "warned", "watch", "watched", "whisper", "whispered", "write", "wrote",
}
DESCRIPTION_RE = re.compile(
    r"\b(?:very|quite|rather|really|extremely|beautifully|slowly|quickly|"
    r"carefully|suddenly|silently|quietly|loudly|softly|deeply|"
    r"[A-Za-z-]*(?:ly|ful|ous|ive|less|ish|ical))\b",
    re.IGNORECASE,
)



def slugify(value, fallback="project"):
    value = (value or "").strip().lower()
    value = re.sub(r"[^a-z0-9]+", "-", value).strip("-")
    return value[:150] or fallback


def unique_slug(db, user_id, title, project_id=None):
    base = slugify(title)
    candidate = base
    n = 2
    while True:
        query = select(Project.id).where(
            Project.user_id == user_id,
            Project.slug == candidate,
        )
        if project_id:
            query = query.where(Project.id != project_id)
        if db.execute(query).first() is None:
            return candidate
        candidate = f"{base}-{n}"
        n += 1


def project_host_slug():
    if not PROJECT_DOMAIN:
        return None
    host = request.host.split(":", 1)[0].lower()
    suffix = "." + PROJECT_DOMAIN
    if not host.endswith(suffix):
        return None
    prefix = host[: -len(suffix)]
    if PROJECT_SUBDOMAIN_PREFIX:
        expected = PROJECT_SUBDOMAIN_PREFIX + "-"
        if not prefix.startswith(expected):
            return None
        prefix = prefix[len(expected):]
    if re.fullmatch(r"[a-z0-9-]{1,150}", prefix):
        return prefix
    return None


def project_link(project):
    if PROJECT_DOMAIN:
        prefix = (PROJECT_SUBDOMAIN_PREFIX + "-") if PROJECT_SUBDOMAIN_PREFIX else ""
        return f"https://{prefix}{project.slug}.{PROJECT_DOMAIN}/"
    return url_for("project_editor", slug=project.slug)


class Sanitizer(HTMLParser):
    SAFE_STYLE_PROPERTIES = {
        "color", "background-color", "font-size", "text-align",
        "font-family", "letter-spacing", "margin-left", "margin-right",
    }

    # Elements whose text is code or markup, never manuscript prose.
    DROP_CONTENT_TAGS = {"script", "style", "template", "noscript", "iframe", "object", "svg", "math"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.skip_depth = 0

    def safe_style(self, style):
        safe = []
        for declaration in (style or "").split(";"):
            if ":" not in declaration:
                continue
            name, value = declaration.split(":", 1)
            name = name.strip().lower()
            value = value.strip()
            if name not in self.SAFE_STYLE_PROPERTIES:
                continue
            if re.fullmatch(r"(?:#[0-9a-f]{3,8}|[a-zA-Z ]+|[0-9.]+(?:px|pt|em|rem|%)?)", value):
                safe.append(f"{name}:{value}")
        return ";".join(safe)

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in self.DROP_CONTENT_TAGS:
            self.skip_depth += 1
            return
        if self.skip_depth or tag not in ALLOWED_HTML_TAGS:
            return

        if tag == "a":
            href = ""
            for key, value in attrs:
                if key.lower() == "href" and value:
                    href = value.strip()
            if href.startswith(("https://", "http://", "mailto:")):
                self.parts.append(
                    f'<a href="{escape(href, quote=True)}" target="_blank" rel="noopener">'
                )
            else:
                self.parts.append("<a>")
            return

        if tag == "span":
            styles = ""
            for key, value in attrs:
                if key.lower() == "style":
                    styles = self.safe_style(value)
            if styles:
                self.parts.append(f'<span style="{escape(styles, quote=True)}">')
            else:
                self.parts.append("<span>")
            return

        if tag in {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6"}:
            styles = ""
            for key, value in attrs:
                if key.lower() == "style":
                    styles = self.safe_style(value)
            self.parts.append(f"<{tag}{(' style=' + chr(34) + escape(styles, quote=True) + chr(34)) if styles else ''}>")
            return

        self.parts.append(f"<{tag}>")

    def handle_startendtag(self, tag, attrs):
        if self.skip_depth:
            return
        if tag.lower() == "br":
            self.parts.append("<br>")
        elif tag.lower() == "hr":
            self.parts.append("<hr>")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in self.DROP_CONTENT_TAGS:
            self.skip_depth = max(0, self.skip_depth - 1)
            return
        if self.skip_depth:
            return
        if tag in ALLOWED_HTML_TAGS and tag not in {"br", "hr"}:
            self.parts.append(f"</{tag}>")

    def handle_data(self, data):
        if not self.skip_depth:
            self.parts.append(escape(data))


class TextExtractor(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def _newline(self):
        if self.parts and not self.parts[-1].endswith("\n"):
            self.parts.append("\n")

    def handle_starttag(self, tag, attrs):
        if tag.lower() in BLOCK_TAGS:
            self._newline()

    def handle_endtag(self, tag):
        if tag.lower() in BLOCK_TAGS:
            self._newline()

    def handle_data(self, data):
        self.parts.append(data)


def sanitize_html(value):
    parser = Sanitizer()
    parser.feed(value or "")
    parser.close()
    return "".join(parser.parts).strip()


def html_to_text(content):
    parser = TextExtractor()
    parser.feed(content or "")
    parser.close()
    value = "".join(parser.parts).replace("\xa0", " ")
    value = re.sub(r"[ \t]+", " ", value)
    value = re.sub(r" *\n *", "\n", value)
    return value.strip()


def text_to_html(value):
    paragraphs = re.split(r"\n\s*\n", (value or "").strip())
    if paragraphs == [""]:
        return "<p></p>"
    return "".join(
        f"<p>{escape(paragraph).replace(chr(10), '<br>')}</p>"
        for paragraph in paragraphs
    )


def _xml_hex_color(node, xpath):
    value = node.find(xpath, namespaces={"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"})
    return value.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val") if value is not None else None


def _run_html(run):
    text = "".join(run.itertext())
    if not text:
        return ""
    output = escape(text).replace("\n", "<br>")

    rpr = run.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}rPr")
    styles = []
    if rpr is not None:
        color = rpr.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}color")
        if color is not None and color.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val"):
            value = color.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val")
            if re.fullmatch(r"[0-9A-Fa-f]{6}", value):
                styles.append(f"color:#{value}")

        size = rpr.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}sz")
        if size is not None and size.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val"):
            try:
                points = int(size.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val")) / 2
                styles.append(f"font-size:{points:g}pt")
            except ValueError:
                pass

        highlight = rpr.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}highlight")
        if highlight is not None and highlight.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val"):
            highlight_value = highlight.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val")
            palette = {
                "yellow": "#fff3a3", "green": "#d8ead8", "cyan": "#d7f0f2",
                "magenta": "#f0d8e9", "blue": "#dbe8f7", "red": "#f4d6d1",
            }
            if highlight_value in palette:
                styles.append(f"background-color:{palette[highlight_value]}")

        if rpr.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}b") is not None:
            output = f"<strong>{output}</strong>"
        if rpr.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}i") is not None:
            output = f"<em>{output}</em>"
        if rpr.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}u") is not None:
            output = f"<u>{output}</u>"
        if rpr.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}strike") is not None:
            output = f"<s>{output}</s>"

    if styles:
        output = f'<span style="{";".join(styles)}">{output}</span>'
    return output


def docx_to_html(raw_bytes):
    # Read the DOCX package directly. In addition to being faster for large
    # manuscripts, this makes heading detection independent of Word's style
    # naming conventions: outline levels and style definitions are both checked.
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    qn = lambda local: "{%s}%s" % (ns["w"], local)

    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as archive:
        document_root = etree.fromstring(archive.read("word/document.xml"))
        style_map = {}

        if "word/styles.xml" in archive.namelist():
            styles_root = etree.fromstring(archive.read("word/styles.xml"))
            for style in styles_root.xpath(".//w:style[@w:type='paragraph']", namespaces=ns):
                style_id = style.get(qn("styleId"), "")
                name_node = style.find("w:name", ns)
                style_name = name_node.get(qn("val"), "") if name_node is not None else ""
                outline_node = style.find(".//w:outlineLvl", ns)
                outline_level = outline_node.get(qn("val")) if outline_node is not None else None

                level = None
                match = re.search(r"(?:heading|titre)\s*([1-6])", style_name, re.IGNORECASE)
                if not match:
                    match = re.search(r"(?:heading|titre)([1-6])", style_id, re.IGNORECASE)
                if match:
                    level = int(match.group(1))
                elif outline_level is not None and outline_level.isdigit():
                    level = min(6, int(outline_level) + 1)

                if style_id:
                    style_map[style_id] = {"name": style_name, "level": level}

    blocks = []
    body = document_root.find("w:body", ns)
    paragraphs = body.findall("w:p", ns) if body is not None else []

    for paragraph in paragraphs:
        ppr = paragraph.find("w:pPr", ns)
        style_id = ""
        if ppr is not None:
            pstyle = ppr.find("w:pStyle", ns)
            if pstyle is not None:
                style_id = pstyle.get(qn("val"), "") or ""

        style_info = style_map.get(style_id, {})
        style_name = style_info.get("name", "") or ""
        heading_level = style_info.get("level")

        if ppr is not None and heading_level is None:
            outline_node = ppr.find("w:outlineLvl", ns)
            if outline_node is not None and outline_node.get(qn("val"), "").isdigit():
                heading_level = min(6, int(outline_node.get(qn("val"))) + 1)

        heading_match = re.search(
            r"(?:heading|titre)\s*([1-6])",
            style_name,
            flags=re.IGNORECASE,
        )
        if heading_match:
            heading_level = int(heading_match.group(1))

        run_html = []
        for child in paragraph:
            tag = etree.QName(child).localname
            if tag == "r":
                run_html.append(_run_html(child))
            elif tag == "hyperlink":
                for run in child.xpath(".//w:r", namespaces=ns):
                    run_html.append(_run_html(run))

        paragraph_body = "".join(run_html)
        if not paragraph_body:
            paragraph_body = "<br>"

        paragraph_styles = []
        if ppr is not None:
            jc = ppr.find("w:jc", ns)
            if jc is not None:
                align = jc.get(qn("val"), "")
                if align in {"left", "center", "right", "both", "justify"}:
                    paragraph_styles.append(
                        "text-align:" + ("justify" if align in {"both", "justify"} else align)
                    )

            shd = ppr.find("w:shd", ns)
            fill = shd.get(qn("fill"), "") if shd is not None else ""
            if re.fullmatch(r"[0-9A-Fa-f]{6}", fill or ""):
                paragraph_styles.append(f"background-color:#{fill}")

            borders = ppr.find("w:pBdr", ns)
            if borders is not None:
                separator_found = False
                for side_name in ("bottom", "top"):
                    side = borders.find(f"w:{side_name}", ns)
                    if side is not None and side.get(qn("val"), "") not in {"", "nil"}:
                        separator_found = True
                        break
                if separator_found:
                    blocks.append("<hr>")

        style_attr = (
            ' style="' + escape(";".join(paragraph_styles), quote=True) + '"'
            if paragraph_styles else ""
        )

        if heading_level:
            tag = f"h{heading_level}"
        elif "quote" in style_name.lower():
            tag = "blockquote"
        elif style_name.lower() in {"title", "subtitle"}:
            tag = "h1" if style_name.lower() == "title" else "h2"
        else:
            tag = "p"

        blocks.append(f"<{tag}{style_attr}>{paragraph_body}</{tag}>")

    return "".join(blocks)


def pdf_to_html(raw_bytes):
    reader = PyPDF2.PdfReader(io.BytesIO(raw_bytes))
    pages = []
    for page in reader.pages:
        value = page.extract_text() or ""
        if value.strip():
            pages.append(value.strip())
    return text_to_html("\n\n".join(pages))


def parse_uploaded_file(file_storage):
    filename = (file_storage.filename or "").strip()
    lower = filename.lower()
    raw = file_storage.read()

    if lower.endswith(".txt"):
        return filename, text_to_html(raw.decode("utf-8-sig", errors="replace"))
    if lower.endswith(".docx"):
        return filename, docx_to_html(raw)
    if lower.endswith(".pdf"):
        return filename, pdf_to_html(raw)
    raise ValueError("Unsupported file type. Please use .txt, .docx, or .pdf.")


def sentence_spans(value):
    output = []
    for match in SENTENCE_RE.finditer(value or ""):
        snippet = match.group(0).strip()
        if not snippet:
            continue
        leading = len(match.group(0)) - len(match.group(0).lstrip())
        trailing = len(match.group(0).rstrip())
        output.append((match.start() + leading, match.start() + trailing, snippet))
    return output


def _proper_noun_candidates(value):
    stats = {}
    sentence_has_word = False
    cursor = 0

    for match in WORD_RE.finditer(value or ""):
        between = (value or "")[cursor:match.start()]
        if re.search(r"[.!?\n]", between):
            sentence_has_word = False

        raw = match.group(0)
        word = raw.lower().replace("’", "'").strip("'")
        if len(word) >= 2 and word not in STOP_WORDS:
            row = stats.setdefault(
                word,
                {"capitalized": 0, "lowercase": 0, "non_initial": 0, "sentence_initial": 0},
            )
            if raw[0].isupper():
                row["capitalized"] += 1
                if sentence_has_word:
                    row["non_initial"] += 1
                else:
                    row["sentence_initial"] += 1
            else:
                row["lowercase"] += 1

        sentence_has_word = True
        cursor = match.end()

    return {
        word
        for word, row in stats.items()
        if row["lowercase"] == 0
        and word not in COMMON_CAPITALIZED_WORDS
        and (
            row["non_initial"] > 0
            or (row["sentence_initial"] >= 2 and (word in COMMON_PROPER_NAMES or row["capitalized"] >= 3))
        )
    }

def _sentence_profile(snippet):
    words = [
        match.group(0).lower().replace("’", "'").strip("'")
        for match in WORD_RE.finditer(snippet)
    ]
    content_words = [word for word in words if word not in STOP_WORDS]
    unique_content = len(set(content_words))
    word_count = len(words)
    content_count = len(content_words)
    event_count = sum(1 for word in words if word in EVENT_VERBS)
    description_count = len(DESCRIPTION_RE.findall(snippet))
    dialogue = 1 if re.search(r'["“”]', snippet) else 0
    questions = snippet.count("?")
    exclamations = snippet.count("!")
    return {
        "word_count": word_count,
        "content_word_count": content_count,
        "content_variety": (unique_content / content_count) if content_count else 1.0,
        "event_count": event_count,
        "event_density": (event_count / word_count) if word_count else 0.0,
        "description_count": description_count,
        "description_density": (description_count / word_count) if word_count else 0.0,
        "dialogue": dialogue,
        "questions": questions,
        "exclamations": exclamations,
    }

def _is_participle(word):
    word = word.lower().strip("'")
    return (
        word in IRREGULAR_PARTICIPLES
        or word.endswith("ed")
        or word.endswith("en")
        or word.endswith("wn")
        or word.endswith("t")
    )


def _passive_findings(snippet, start):
    findings = []
    seen_spans = set()

    for pattern in (PASSIVE_AUX_RE, GET_PASSIVE_RE):
        for match in pattern.finditer(snippet):
            participle = match.group("participle")
            if not _is_participle(participle):
                continue
            span = (match.start(), match.end())
            if span in seen_spans:
                continue
            seen_spans.add(span)

            trailing = snippet[match.end():match.end() + 90]
            agent_match = re.search(
                r"\bby\s+(?:the|a|an)?\s*[A-Za-z][A-Za-z'’-]*\b",
                trailing,
                re.IGNORECASE,
            )
            has_agent = bool(agent_match)
            reason = (
                "High-confidence passive voice — explicit agent"
                if has_agent
                else "Possible passive voice — action recipient is in subject position"
            )
            findings.append({
                "sentence": snippet[:500],
                "start": start,
                "end": start + len(snippet),
                "reason": reason,
                "confidence": "high" if has_agent else "medium",
            })
    return findings


OVERLONG_SENTENCE_WORDS = 40


def analyse_text(value):
    value = value or ""
    if not value.strip():
        return {
            "word_count": 0,
            "words": [],
            "names": [],
            "passive": [],
            "pacing": [],
            "flagged_count": 0,
        }

    sentence_ranges = sentence_spans(value)
    proper_nouns = _proper_noun_candidates(value)
    word_count = sum(1 for _ in WORD_COUNT_RE.finditer(value))
    counts = {}
    name_counts = {}
    name_display = {}

    for match in WORD_RE.finditer(value):
        raw = match.group(0)
        word = raw.lower().replace("’", "'").strip("'")
        if len(word) < 2 or word in STOP_WORDS:
            continue
        if word in proper_nouns:
            name_counts[word] = name_counts.get(word, 0) + 1
            if word not in name_display and raw[0].isupper():
                name_display[word] = raw.replace("’", "'")
            continue
        counts[word] = counts.get(word, 0) + 1

    names = [
        {"word": name_display.get(word, word), "count": count}
        for word, count in sorted(
            ((word, count) for word, count in name_counts.items() if count > 3),
            key=lambda pair: (-pair[1], pair[0]),
        )[:50]
    ]

    frequent = sorted(
        ((word, count) for word, count in counts.items() if count > 3),
        key=lambda pair: (-pair[1], pair[0]),
    )[:100]
    frequent_set = {word for word, _ in frequent}

    contexts = {}
    for start, end, snippet in sentence_ranges:
        if frequent_set and len(contexts) >= len(frequent_set):
            break
        for match in WORD_RE.finditer(snippet):
            word = match.group(0).lower().replace("’", "'").strip("'")
            if word in frequent_set:
                bucket = contexts.setdefault(word, [])
                if len(bucket) < 3 and snippet[:300] not in bucket:
                    bucket.append(snippet[:300])

    words = [
        {"word": word, "count": count, "contexts": contexts.get(word, [])}
        for word, count in frequent
    ]

    profiles = []
    passive = []
    for start, end, snippet in sentence_ranges:
        profile = _sentence_profile(snippet)
        profile.update({"start": start, "end": end, "sentence": snippet})
        profiles.append(profile)
        passive.extend(_passive_findings(snippet, start))
        if len(passive) >= 120:
            passive = passive[:120]
            # Continue building sentence profiles for pacing.

    pacing = []

    def window_text(window):
        return " ".join(item["sentence"].strip() for item in window)

    # Too fast / event compression: several short sentences with concentrated
    # action, suggesting that major beats may be arriving before the reader can
    # process the change, reaction, or consequence.
    for i in range(max(0, len(profiles) - 2)):
        window = profiles[i:i + 3]
        total_words = sum(item["word_count"] for item in window)
        avg_words = total_words / 3
        event_total = sum(item["event_count"] for item in window)
        event_density = event_total / total_words if total_words else 0.0
        short_sentences = sum(item["word_count"] <= 15 for item in window)
        if (
            short_sentences >= 2
            and event_total >= 2
            and avg_words <= 17
            and event_density >= 0.055
        ):
            pacing.append({
                "sentence": window_text(window)[:650],
                "start": window[0]["start"],
                "end": window[-1]["end"],
                "reason": "Too fast — possible event compression",
                "word_count": total_words,
                "confidence": "medium",
            })
        if len(pacing) >= 80:
            break

    # Too slow / dragging: several long sentences with little event movement,
    # heavy description, repetitive content vocabulary, or dialogue that keeps
    # the plot in place without a change in stakes.
    if len(pacing) < 80:
        for i in range(max(0, len(profiles) - 3)):
            window = profiles[i:i + 4]
            total_words = sum(item["word_count"] for item in window)
            avg_words = total_words / 4
            event_total = sum(item["event_count"] for item in window)
            event_density = event_total / total_words if total_words else 0.0
            description_density = sum(item["description_count"] for item in window) / total_words if total_words else 0.0
            dialogue_rate = sum(item["dialogue"] for item in window) / 4
            variety = sum(item["content_variety"] for item in window) / 4
            drag_signal = (
                description_density >= 0.06
                or dialogue_rate >= 0.5
                or variety <= 0.62
            )
            if (
                avg_words >= 12
                and event_total <= 2
                and event_density <= 0.04
                and drag_signal
            ):
                pacing.append({
                    "sentence": window_text(window)[:700],
                    "start": window[0]["start"],
                    "end": window[-1]["end"],
                    "reason": "Too slow — possible dragging passage",
                    "word_count": total_words,
                    "confidence": "medium",
                })
            if len(pacing) >= 80:
                break

    # Flat dynamics: a run of medium-length sentences with almost identical
    # rhythm and event activity, indicating a sustained single-gear passage.
    if len(pacing) < 100 and len(profiles) >= 8:
        for i in range(len(profiles) - 7):
            window = profiles[i:i + 8]
            lengths = [item["word_count"] for item in window]
            events = [item["event_count"] for item in window]
            mean_len = sum(lengths) / 8
            variance = sum((x - mean_len) ** 2 for x in lengths) / 8
            stdev = variance ** 0.5
            event_range = max(events) - min(events)
            rhythm_scores = [
                (item["word_count"] / 8.0)
                + (item["event_count"] * 2.0)
                + (item["dialogue"] * 0.6)
                + ((item["questions"] + item["exclamations"]) * 0.5)
                for item in window
            ]
            rhythm_mean = sum(rhythm_scores) / 8
            rhythm_variance = sum((score - rhythm_mean) ** 2 for score in rhythm_scores) / 8
            rhythm_stdev = rhythm_variance ** 0.5
            if (
                5 <= mean_len <= 28
                and stdev <= 4.5
                and event_range <= 1
                and rhythm_stdev <= 1.7
            ):
                pacing.append({
                    "sentence": window_text(window)[:750],
                    "start": window[0]["start"],
                    "end": window[-1]["end"],
                    "reason": "Flat dynamics — sustained single-gear rhythm",
                    "word_count": sum(lengths),
                    "confidence": "medium",
                })
            if len(pacing) >= 100:
                break

    # Overlong sentences: a single sentence long enough to lose the reader.
    for item in profiles:
        if len(pacing) >= 100:
            break
        if item["word_count"] > OVERLONG_SENTENCE_WORDS:
            pacing.append({
                "sentence": item["sentence"][:650],
                "start": item["start"],
                "end": item["end"],
                "reason": "Overlong sentence — consider splitting",
                "word_count": item["word_count"],
                "confidence": "medium",
            })

    # Deduplicate overlapping findings of the same type so one slow or flat
    # stretch produces one useful finding rather than a card for every shift.
    deduped = []
    last_end_by_reason = {}
    for item in pacing:
        reason = item["reason"]
        previous_end = last_end_by_reason.get(reason, -1)
        if item["start"] <= previous_end:
            continue
        deduped.append(item)
        last_end_by_reason[reason] = item["end"]

    pacing = sorted(deduped[:100], key=lambda item: (item["start"], item["end"]))
    passive = passive[:120]

    return {
        "word_count": word_count,
        "words": words,
        "names": names,
        "passive": passive,
        "pacing": pacing,
        "flagged_count": len(words) + len(passive) + len(pacing),
    }

def get_db():
    return SessionLocal()


def migrate_schema():
    Base.metadata.create_all(engine)

    inspector = inspect(engine)
    tables = set(inspector.get_table_names())

    # The previous version used SQLite/SQL statements directly. Add the new
    # slug column to that schema if an existing local database is reused.
    if "projects" in tables:
        columns = {column["name"] for column in inspector.get_columns("projects")}
        if "slug" not in columns:
            with engine.begin() as connection:
                connection.execute(sql_text("ALTER TABLE projects ADD COLUMN slug VARCHAR(180)"))
    if "users" in tables:
        columns = {column["name"] for column in inspector.get_columns("users")}
        if "sessions_after" not in columns:
            with engine.begin() as connection:
                connection.execute(sql_text("ALTER TABLE users ADD COLUMN sessions_after INTEGER NOT NULL DEFAULT 0"))
    if "reader_invites" in tables:
        columns = {column["name"] for column in inspector.get_columns("reader_invites")}
        if "agreed_at" not in columns:
            with engine.begin() as connection:
                connection.execute(sql_text("ALTER TABLE reader_invites ADD COLUMN agreed_at DATETIME"))
        if "chapter_limit" not in columns:
            with engine.begin() as connection:
                connection.execute(sql_text("ALTER TABLE reader_invites ADD COLUMN chapter_limit INTEGER NOT NULL DEFAULT 0"))
        if "paused" not in columns:
            with engine.begin() as connection:
                connection.execute(sql_text("ALTER TABLE reader_invites ADD COLUMN paused BOOLEAN NOT NULL DEFAULT 0"))
        if "blocked_attempts" not in columns:
            with engine.begin() as connection:
                connection.execute(sql_text("ALTER TABLE reader_invites ADD COLUMN blocked_attempts INTEGER NOT NULL DEFAULT 0"))
                connection.execute(sql_text("ALTER TABLE reader_invites ADD COLUMN last_blocked_at DATETIME"))

    db = get_db()
    try:
        users = db.execute(select(User)).scalars().all()
        for user in users:
            legacy_projects = db.execute(
                select(Project)
                .where(Project.user_id == user.id)
                .order_by(Project.id)
            ).scalars().all()

            if not legacy_projects and "documents" in tables:
                # Best-effort migration from the previous single-document schema.
                rows = db.execute(
                    sql_text(
                        "SELECT content FROM documents WHERE user_id = :user_id"
                    ),
                    {"user_id": user.id},
                ).fetchall()
                legacy_content = rows[0][0] if rows else ""
                project = Project(
                    user_id=user.id,
                    title="My manuscript",
                    slug=None,
                    content=sanitize_html(legacy_content),
                )
                db.add(project)
                db.flush()
                legacy_projects = [project]

            for project in legacy_projects:
                if not project.slug:
                    project.slug = unique_slug(db, user.id, project.title, project.id)

        db.commit()
    finally:
        db.close()


def now_ms():
    return int(datetime.utcnow().replace(tzinfo=timezone.utc).timestamp() * 1000)


def current_user():
    user_id = session.get("user_id")
    if not user_id:
        return None
    db = get_db()
    try:
        user = db.get(User, int(user_id))
        if user and int(session.get("iat") or 0) < int(user.sessions_after or 0):
            session.clear()
            return None
        return user
    finally:
        db.close()


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not current_user():
            return redirect(url_for("login_page"))
        return view(*args, **kwargs)
    return wrapped


def api_login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not current_user():
            return jsonify({"error": "Authentication required."}), 401
        return view(*args, **kwargs)
    return wrapped


def project_for_user(db, project_id, user_id):
    return db.execute(
        select(Project).where(
            Project.id == project_id,
            Project.user_id == user_id,
        )
    ).scalar_one_or_none()


def project_for_slug(db, slug, user_id):
    return db.execute(
        select(Project).where(
            Project.slug == slug,
            Project.user_id == user_id,
        )
    ).scalar_one_or_none()


def approximate_word_count(content):
    """Same estimate the Worker computes in SQL: spaces plus block starts."""
    content = content or ""
    return content.count(" ") + content.count("<p") + content.count("<h") + content.count("<li")


def project_payload(project, include_content=False):
    payload = {
        "id": project.id,
        "title": project.title,
        "slug": project.slug,
        "source_filename": project.source_filename or "",
        "created_at": project.created_at.isoformat() if project.created_at else None,
        "updated_at": project.updated_at.isoformat() if project.updated_at else None,
        "url": project_link(project),
    }
    if include_content:
        payload["content"] = project.content or ""
        payload["analysis"] = json.loads(project.analysis_json or "{}")
    return payload


@app.route("/")
def index():
    host_slug = project_host_slug()
    if host_slug:
        user = current_user()
        if not user:
            return redirect(url_for("login_page"))
        db = get_db()
        try:
            project = project_for_slug(db, host_slug, user.id)
            if not project:
                return frontend_page("not_found.html"), 404
            return frontend_page("editor.html")
        finally:
            db.close()
    if current_user():
        return redirect(url_for("projects"))
    return frontend_page("index.html")


@app.route("/login/")
@app.route("/login")
def login_page():
    if current_user():
        return redirect(url_for("projects"))
    return frontend_page("login.html")


@app.route("/projects/")
@app.route("/projects")
@login_required
def projects():
    return frontend_page("projects.html")


@app.route("/editor/")
@app.route("/editor")
@login_required
def editor():
    db = get_db()
    try:
        first_project = db.execute(
            select(Project).where(Project.user_id == current_user().id).order_by(Project.updated_at.desc(), Project.id.desc())
        ).scalars().first()
        if not first_project:
            first_project = Project(
                user_id=current_user().id,
                title="Untitled manuscript",
                slug=None,
                content="",
            )
            db.add(first_project)
            db.flush()
            first_project.slug = unique_slug(db, current_user().id, first_project.title, first_project.id)
            db.commit()
        return redirect(project_link(first_project))
    finally:
        db.close()


@app.route("/project/<slug>/")
@app.route("/project/<slug>")
@login_required
def project_editor(slug):
    db = get_db()
    try:
        project = project_for_slug(db, slug, current_user().id)
        if not project:
            return frontend_page("not_found.html"), 404
        return frontend_page("editor.html")
    finally:
        db.close()


@app.route("/auth", methods=["POST"])
def auth():
    data = request.get_json(silent=True) or request.form
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    action = data.get("action", "login")
    remember = data.get("remember", True) not in (False, "false", "0", "off", 0)

    if not email or not password:
        return jsonify({"error": "Email and password are required."}), 400
    if len(password) < 8:
        return jsonify({"error": "Your password must be at least 8 characters."}), 400

    db = get_db()
    try:
        user = db.execute(select(User).where(User.email == email)).scalar_one_or_none()

        if action == "register":
            if user:
                return jsonify({"error": "An account with that email already exists. Please sign in."}), 409

            user = User(
                email=email,
                password_hash=generate_password_hash(password),
            )
            db.add(user)
            db.flush()

            project = Project(
                user_id=user.id,
                title="Untitled manuscript",
                slug=unique_slug(db, user.id, "Untitled manuscript"),
                content="",
            )
            db.add(project)
            db.commit()

            session.clear()
            session.permanent = remember
            session["user_id"] = user.id
            session["email"] = user.email
            session["iat"] = now_ms()
            return jsonify({"status": "success", "message": "Account created successfully."})

        if action == "login":
            # Five wrong passwords for an email lock it for 15 minutes, whether
            # or not the account exists (see the Worker's /auth).
            email_hash = sha256_hex("login:" + email)
            attempts = db.get(LoginAttempt, email_hash)
            now = now_ms()
            if attempts and attempts.locked_until > now:
                minutes = -(-(attempts.locked_until - now) // 60000)
                response = jsonify({"error": f"Too many sign-in attempts. Try again in {minutes} minute{'' if minutes == 1 else 's'}."})
                return response, 429, {"Retry-After": str(minutes * 60)}
            password_ok = bool(user and check_password_hash(user.password_hash, password))
            if not password_ok:
                if not attempts:
                    attempts = LoginAttempt(email_hash=email_hash, failures=0, locked_until=0)
                    db.add(attempts)
                failures = (0 if attempts.locked_until else attempts.failures) + 1
                if failures >= LOGIN_FAILURES:
                    attempts.failures, attempts.locked_until = 0, now + LOGIN_LOCK_MINUTES * 60000
                    db.commit()
                    return jsonify({"error": f"Too many sign-in attempts. Try again in {LOGIN_LOCK_MINUTES} minutes."}), 429, {"Retry-After": str(LOGIN_LOCK_MINUTES * 60)}
                attempts.failures, attempts.locked_until = failures, 0
                db.commit()
            elif attempts:
                db.delete(attempts)
                db.commit()
            if password_ok:
                session.clear()
                session.permanent = remember
                session["user_id"] = user.id
                session["email"] = user.email
                session["iat"] = now_ms()
                return jsonify({"status": "success", "message": "Logged in successfully."})
            return jsonify({"error": "Invalid email or password."}), 401

        return jsonify({"error": "Unknown authentication action."}), 400
    finally:
        db.close()


@app.route("/logout", methods=["POST"])
def logout():
    session.clear()
    return jsonify({"status": "success"})


@app.route("/api/account", methods=["GET"])
@api_login_required
def account():
    user = current_user()
    return jsonify({"email": user.email})


@app.route("/api/account/sign-out-others", methods=["POST"])
def sign_out_others():
    """Sign out every other browser and device; this one starts a fresh session."""
    origin = request.headers.get("Origin")
    if origin and origin.rstrip("/") != request.host_url.rstrip("/"):
        return jsonify({"error": "Cross-origin request blocked."}), 403
    user = current_user()
    if not user:
        return jsonify({"error": "Authentication required."}), 401
    db = get_db()
    try:
        stamp = now_ms()
        row = db.get(User, user.id)
        row.sessions_after = stamp
        db.commit()
        session["iat"] = stamp
        return jsonify({"status": "signed_out_elsewhere"})
    finally:
        db.close()


@app.route("/api/account/delete", methods=["POST"])
@api_login_required
def delete_account():
    user = current_user()
    data = request.get_json(silent=True) or {}
    password = data.get("password") or ""
    confirmation = (data.get("confirmation") or "").strip()

    if confirmation != "DELETE":
        return jsonify({"error": "Type DELETE to confirm permanent account removal."}), 400
    if not check_password_hash(user.password_hash, password):
        return jsonify({"error": "Your password is incorrect."}), 401

    db = get_db()
    try:
        db.delete(db.get(User, user.id))
        db.commit()
    finally:
        db.close()

    session.clear()
    return jsonify({"status": "deleted"})


def fold_quotes(value):
    return value.replace("‘", "'").replace("’", "'").replace("“", '"').replace("”", '"').lower()


def search_manuscripts(projects, query):
    """Where a query turns up in each manuscript, with up to three snippets."""
    needle = fold_quotes(query)
    results = []
    for project in projects:
        content = project.content or ""
        text = html_to_text(content)
        haystack = fold_quotes(text)
        headings, start_from = [], 0
        for match in re.finditer(r"<h[12][^>]*>([\s\S]*?)</h[12]>", content, re.I):
            title = html_to_text(match.group(1))
            at = text.find(title, start_from) if title else -1
            if at >= 0:
                headings.append((title, at))
                start_from = at + len(title)
        count, snippets = 0, []
        at = haystack.find(needle)
        while at >= 0 and count < 999:
            count += 1
            if len(snippets) < 3:
                start = max(0, text.rfind("\n", 0, at) + 1, at - 70)
                line_end = text.find("\n", at + len(needle))
                end = min(len(text) if line_end < 0 else line_end, at + len(needle) + 70)
                chapter = [title for title, pos in headings if pos <= at]
                snippets.append({
                    "before": ("…" if start > 0 and text[start - 1] != "\n" else "") + text[start:at],
                    "match": text[at:at + len(needle)],
                    "after": text[at + len(needle):end] + ("…" if end < len(text) and text[end] != "\n" else ""),
                    "chapter": chapter[-1] if chapter else "",
                })
            at = haystack.find(needle, at + len(needle))
        if count:
            results.append({"id": project.id, "title": project.title or "Untitled manuscript", "url": project_link(project), "count": count, "snippets": snippets})
    return results[:30]


@app.route("/api/search", methods=["GET"])
@api_login_required
def search_projects():
    """Search the text of every manuscript the writer owns."""
    query = re.sub(r"\s+", " ", request.args.get("q", "")).strip()[:100]
    if len(query) < 2:
        return jsonify({"query": query, "results": []})
    user = current_user()
    db = get_db()
    try:
        projects = db.execute(
            select(Project).where(Project.user_id == user.id).order_by(Project.updated_at.desc()).limit(60)
        ).scalars().all()
        return jsonify({"query": query, "results": search_manuscripts(projects, query)})
    finally:
        db.close()


def recent_activity(raw):
    """Words written per day for the newest 21 days of a synced writing log."""
    try:
        log = (json.loads(raw) if isinstance(raw, str) else raw or {}).get("activity") or {}
    except (ValueError, AttributeError):
        return {}
    if not isinstance(log, dict):
        return {}
    out = {}
    for key in sorted((k for k in log if isinstance(k, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", k)), reverse=True)[:21]:
        item = log[key] if isinstance(log[key], dict) else {}
        try:
            out[key] = max(0, round(float(item.get("last") or 0) - float(item.get("start") or 0)))
        except (TypeError, ValueError):
            out[key] = 0
    return out


@app.route("/api/projects", methods=["GET"])
@api_login_required
def list_projects():
    user = current_user()
    db = get_db()
    try:
        projects = db.execute(
            select(Project)
            .where(Project.user_id == user.id)
            .order_by(Project.updated_at.desc(), Project.id.desc())
        ).scalars().all()
        # Which projects are shared, and how much reader feedback is still open.
        shared = set(db.execute(select(ReaderInvite.project_id).where(ReaderInvite.user_id == user.id)).scalars().all())
        feedback = dict(db.execute(
            select(ReaderComment.project_id, func.count(ReaderComment.id))
            .where(ReaderComment.user_id == user.id, ReaderComment.resolved == 0)
            .group_by(ReaderComment.project_id)
        ).all())
        readers = {
            row[0]: (int(row[1]), int(row[2] or 0))
            for row in db.execute(
                select(ReaderProgress.project_id, func.count(), func.sum(ReaderProgress.finished))
                .where(ReaderProgress.user_id == user.id)
                .group_by(ReaderProgress.project_id)
            ).all()
        }
        # The synced writing log, so cards show recent days from any device.
        notes = {
            row.project_id: row.data
            for row in db.execute(select(ProjectNotes).where(ProjectNotes.user_id == user.id)).scalars().all()
        }
        payloads = []
        for project in projects:
            payload = project_payload(project)
            payload["recent_activity"] = recent_activity(notes.get(project.id))
            payload["word_count"] = approximate_word_count(project.content)
            payload["shared"] = project.id in shared
            payload["reader_feedback"] = int(feedback.get(project.id, 0))
            payload["readers"], payload["readers_finished"] = readers.get(project.id, (0, 0))
            payloads.append(payload)
        return jsonify({"projects": payloads})
    finally:
        db.close()


@app.route("/api/projects", methods=["POST"])
@api_login_required
def create_project():
    user = current_user()
    data = request.get_json(silent=True) or {}
    title = (data.get("title") or "Untitled manuscript").strip()[:160] or "Untitled manuscript"

    db = get_db()
    try:
        project = Project(
            user_id=user.id,
            title=title,
            slug=unique_slug(db, user.id, title),
            content="",
        )
        db.add(project)
        db.commit()
        db.refresh(project)
        return jsonify({"project": project_payload(project, include_content=True)}), 201
    finally:
        db.close()


@app.route("/api/projects/<int:project_id>/duplicate", methods=["POST"])
@api_login_required
def duplicate_project(project_id):
    user = current_user()
    db = get_db()
    try:
        source = project_for_user(db, project_id, user.id)
        if not source:
            return jsonify({"error": "Project not found."}), 404
        title = ((source.title or "Untitled manuscript")[:153] + " (copy)").strip()
        project = Project(
            user_id=user.id,
            title=title,
            slug=unique_slug(db, user.id, title),
            source_filename=source.source_filename or "",
            content=source.content or "",
            analysis_json=source.analysis_json or "{}",
        )
        db.add(project)
        db.commit()
        db.refresh(project)
        return jsonify({"project": project_payload(project, include_content=True)}), 201
    finally:
        db.close()


def snapshot_payload(snapshot, include_content=False):
    created = snapshot.created_at
    payload = {
        "id": snapshot.id,
        "label": snapshot.label,
        "word_count": int(snapshot.word_count or 0),
        "created_at": created.isoformat() + "Z" if created else None,
    }
    if include_content:
        payload["content"] = snapshot.content or ""
    return payload


@app.route("/api/projects/<int:project_id>/snapshots", methods=["GET", "POST"])
@api_login_required
def project_snapshots(project_id):
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        ordered = (
            select(Snapshot)
            .where(Snapshot.project_id == project.id, Snapshot.user_id == user.id)
            .order_by(Snapshot.created_at.desc(), Snapshot.id.desc())
        )
        if request.method == "GET":
            rows = db.execute(ordered).scalars().all()
            return jsonify({"snapshots": [snapshot_payload(row) for row in rows]})
        data = request.get_json(silent=True) or {}
        content = sanitize_html(str(data.get("content") or ""))
        label = (str(data.get("label") or "Snapshot").strip()[:120]) or "Snapshot"
        words = len(re.findall(r"[A-Za-z0-9](?:[A-Za-z0-9'’-]*[A-Za-z0-9])?", html_to_text(content)))
        snapshot = Snapshot(project_id=project.id, user_id=user.id, label=label, content=content, word_count=words)
        db.add(snapshot)
        db.commit()
        db.refresh(snapshot)
        for extra in db.execute(ordered.offset(MAX_SNAPSHOTS_PER_PROJECT)).scalars().all():
            db.delete(extra)
        db.commit()
        return jsonify({"snapshot": snapshot_payload(snapshot)}), 201
    finally:
        db.close()


@app.route("/api/projects/<int:project_id>/notes", methods=["GET", "POST", "PUT"])
@api_login_required
def project_notes(project_id):
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        row = db.get(ProjectNotes, project.id)
        if request.method == "GET":
            try:
                data = json.loads(row.data) if row else {}
            except ValueError:
                data = {}
            updated = row.updated_at.isoformat() + "Z" if row and row.updated_at else None
            return jsonify({"notes": clean_notes(data), "updated_at": updated})
        notes = clean_notes((request.get_json(silent=True) or {}).get("notes"))
        if row is None:
            row = ProjectNotes(project_id=project.id, user_id=user.id)
            db.add(row)
        row.data = json.dumps(notes, ensure_ascii=False)
        row.updated_at = datetime.utcnow()
        db.commit()
        return jsonify({"status": "saved", "updated_at": row.updated_at.isoformat() + "Z", "notes": notes})
    finally:
        db.close()


@app.route("/api/projects/<int:project_id>/share", methods=["GET", "POST", "DELETE"])
@api_login_required
def project_share(project_id):
    """The old open share link is gone: anyone holding it could pass it on."""
    return jsonify({"error": "Open share links have been replaced by personal reader invitations (Projects → Beta readers)."}), 410


@app.route("/api/projects/<int:project_id>/readers", methods=["GET", "POST", "PATCH"])
@app.route("/api/projects/<int:project_id>/readers/<int:invite_id>", methods=["DELETE", "PATCH"])
@app.route("/api/projects/<int:project_id>/readers/<int:invite_id>/link", methods=["POST"])
@api_login_required
def project_readers(project_id, invite_id=None):
    """Personal reader invitations for a project."""
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        url_for_token = lambda token: request.host_url.rstrip("/") + "/read/" + token
        if request.method == "PATCH":
            body = request.get_json(silent=True) or {}
            if not isinstance(body.get("paused"), bool):
                return jsonify({"error": "Say whether reading is paused."}), 400
            query = db.query(ReaderInvite).filter(ReaderInvite.project_id == project.id, ReaderInvite.user_id == user.id)
            if invite_id is not None:
                query = query.filter(ReaderInvite.id == invite_id)
            changed = query.update({ReaderInvite.paused: 1 if body["paused"] else 0}, synchronize_session=False)
            db.commit()
            if invite_id is not None and not changed:
                return jsonify({"error": "Reader not found."}), 404
            return jsonify({"status": "paused" if body["paused"] else "resumed"})
        if invite_id is None and request.method == "GET":
            rows = db.execute(select(ReaderInvite).where(ReaderInvite.project_id == project.id, ReaderInvite.user_id == user.id).order_by(ReaderInvite.created_at, ReaderInvite.id)).scalars().all()
            progress = {p.reader_key: p for p in db.execute(select(ReaderProgress).where(ReaderProgress.project_id == project.id, ReaderProgress.user_id == user.id)).scalars().all()}
            return jsonify({"readers": [invite_payload(row, progress.get(f"invite-{row.id}")) for row in rows]})
        if invite_id is None:
            body = request.get_json(silent=True) or {}
            name = clip(body.get("name"), 60).strip()
            if not name:
                return jsonify({"error": "Give the reader a name, so you know whose feedback is whose."}), 400
            count = db.execute(select(func.count(ReaderInvite.id)).where(ReaderInvite.project_id == project.id, ReaderInvite.user_id == user.id)).scalar() or 0
            if count >= MAX_INVITES:
                return jsonify({"error": f"A project can have up to {MAX_INVITES} readers. Remove one first."}), 400
            try:
                days = int(float(body.get("days") or 0))
            except (TypeError, ValueError):
                days = 0
            try:
                chapter_limit = max(0, min(999, int(float(body.get("chapters") or 0))))
            except (TypeError, ValueError):
                chapter_limit = 0
            token = secrets.token_urlsafe(18)
            row = ReaderInvite(project_id=project.id, user_id=user.id, name=name, token_hash=sha256_hex(token), created_at=datetime.utcnow(),
                               expires_at=datetime.utcnow() + timedelta(days=min(days, 365)) if days > 0 else None, opens=0, chapter_limit=chapter_limit)
            db.add(row)
            db.commit()
            return jsonify({"reader": invite_payload(row), "url": url_for_token(token)}), 201
        row = db.get(ReaderInvite, invite_id)
        if not row or row.project_id != project.id or row.user_id != user.id:
            return jsonify({"error": "Reader not found."}), 404
        if request.method == "POST":
            token = secrets.token_urlsafe(18)
            row.token_hash = sha256_hex(token)
            row.device_hash = None
            row.blocked_attempts, row.last_blocked_at = 0, None
            db.commit()
            return jsonify({"reader": invite_payload(row), "url": url_for_token(token)})
        db.query(ReaderProgress).filter(ReaderProgress.project_id == project.id, ReaderProgress.reader_key == f"invite-{row.id}").delete()
        db.delete(row)
        db.commit()
        return jsonify({"status": "removed"})
    finally:
        db.close()


@app.route("/api/read/<token>", methods=["GET"])
def read_shared(token):
    """The manuscript for an invited reader on their own device."""
    db = get_db()
    try:
        invite, cookie, error, status = reader_access(db, token)
        if error:
            return reader_response({"error": error}, status)
        project = db.get(Project, invite.project_id)
        content, partial = first_chapters(project.content or "", invite.chapter_limit or 0)
        words = len(re.findall(r"[A-Za-z0-9](?:[A-Za-z0-9'’-]*[A-Za-z0-9])?", html_to_text(content)))
        if not invite.agreed_at:
            gate = {"agreement_needed": True, "title": project.title or "Untitled manuscript", "words": words, "reader": {"name": invite.name}, "expires_at": iso(invite.expires_at)}
            db.commit()
            return reader_response(gate, 200, invite, cookie)
        invite.last_seen_at = datetime.utcnow()
        invite.opens = (invite.opens or 0) + 1
        db.commit()
        payload = {
            "title": project.title or "Untitled manuscript", "html": fingerprint_html(reader_html(content), invite.id), "words": words, "updated_at": iso(project.updated_at),
            "reader": {"name": invite.name, "code": f"{invite.id:04d}-" + sha256_hex(invite.token_hash)[:6]},
            "expires_at": iso(invite.expires_at),
            "partial": partial,
        }
        return reader_response(payload, 200, invite, cookie)
    finally:
        db.close()


@app.route("/api/read/<token>/agree", methods=["POST"])
def read_shared_agree(token):
    """The reader agrees to keep the draft confidential before any text is sent."""
    origin = request.headers.get("Origin")
    if origin and origin.rstrip("/") != request.host_url.rstrip("/"):
        return jsonify({"error": "Cross-origin request blocked."}), 403
    db = get_db()
    try:
        invite, cookie, error, status = reader_access(db, token)
        if error:
            return reader_response({"error": error}, status)
        if not invite.agreed_at:
            invite.agreed_at = datetime.utcnow()
            db.commit()
        return reader_response({"status": "agreed"}, 200, invite, cookie)
    finally:
        db.close()


@app.route("/api/read/<token>/comments", methods=["POST"])
def read_shared_comment(token):
    """An invited reader leaves feedback on a paragraph."""
    origin = request.headers.get("Origin")
    if origin and origin.rstrip("/") != request.host_url.rstrip("/"):
        return jsonify({"error": "Cross-origin request blocked."}), 403
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", token or ""):
        return jsonify({"error": "This link has been turned off or never existed."}), 404
    db = get_db()
    try:
        share, cookie, error, status = reader_access(db, token)
        if error:
            return reader_response({"error": error}, status)
        if not share.agreed_at:
            return reader_response({"error": "Agree to keep the draft confidential first."}, 403)
        body = request.get_json(silent=True) or {}
        text = clip(body.get("text"), 2000).strip()
        reaction = body.get("reaction") if body.get("reaction") in READER_REACTIONS else ""
        if not text and not reaction:
            return jsonify({"error": "Write a comment or pick a reaction first."}), 400
        quote = clip(body.get("quote"), 500).strip()
        prefix, suffix = clip(body.get("prefix"), 64), clip(body.get("suffix"), 64)
        now = datetime.utcnow()
        if reaction:
            if not quote:
                return reader_response({"error": "Choose the paragraph you're reacting to."}, 400)
            reacted = db.execute(select(func.count(ReaderReaction.id)).where(ReaderReaction.project_id == share.project_id)).scalar() or 0
            if reacted >= MAX_READER_REACTIONS:
                return jsonify({"error": "This manuscript has received as many reactions as it can hold. Thank you!"}), 429
        if text:
            count = db.execute(select(func.count(ReaderComment.id)).where(ReaderComment.project_id == share.project_id)).scalar() or 0
            if count >= MAX_READER_COMMENTS:
                return jsonify({"error": "This manuscript has received as many comments as it can hold. Thank you!"}), 429
            db.add(ReaderComment(
                project_id=share.project_id, user_id=share.user_id, reader_name=clip(share.name, 60),
                quote=quote, prefix=prefix, suffix=suffix, text=text, resolved=0, created_at=now,
            ))
        if reaction:
            db.add(ReaderReaction(project_id=share.project_id, user_id=share.user_id, reaction=reaction, quote=quote, prefix=prefix, suffix=suffix, created_at=now))
        db.commit()
        return reader_response({"status": "sent"}, 201, share, cookie)
    finally:
        db.close()


@app.route("/api/read/<token>/progress", methods=["POST"])
def read_shared_progress(token):
    """How far an invited reader got. Only ever moves forward."""
    origin = request.headers.get("Origin")
    if origin and origin.rstrip("/") != request.host_url.rstrip("/"):
        return jsonify({"error": "Cross-origin request blocked."}), 403
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", token or ""):
        return jsonify({"error": "This link has been turned off or never existed."}), 404
    db = get_db()
    try:
        share, cookie, error, status = reader_access(db, token)
        if error:
            return reader_response({"error": error}, status)
        if not share.agreed_at:
            return reader_response({"error": "Agree to keep the draft confidential first."}, 403)
        body = request.get_json(silent=True) or {}
        key = f"invite-{share.id}"
        def number(value):
            try:
                return int(float(value))
            except (TypeError, ValueError):
                return 0
        chapters = max(0, min(2000, number(body.get("chapters"))))
        furthest = max(0, min(chapters, number(body.get("chapter"))))
        row = db.get(ReaderProgress, (share.project_id, key))
        if not row:
            count = db.execute(select(func.count()).select_from(ReaderProgress).where(ReaderProgress.project_id == share.project_id)).scalar() or 0
            if count >= MAX_READERS:
                return jsonify({"status": "full"}), 202
            row = ReaderProgress(project_id=share.project_id, reader_key=key, user_id=share.user_id, furthest=0, chapters=0, finished=0)
            db.add(row)
        row.furthest = max(row.furthest or 0, furthest)
        row.finished = max(row.finished or 0, 1 if body.get("finished") else 0)
        row.chapters = chapters
        row.updated_at = datetime.utcnow()
        db.commit()
        return reader_response({"status": "saved"}, 200, share, cookie)
    finally:
        db.close()


@app.route("/api/projects/<int:project_id>/reader-comments", methods=["GET"])
@app.route("/api/projects/<int:project_id>/reader-comments/<int:comment_id>", methods=["PATCH", "DELETE"])
@api_login_required
def project_reader_comments(project_id, comment_id=None):
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        if comment_id is None:
            rows = db.execute(select(ReaderComment).where(ReaderComment.project_id == project.id, ReaderComment.user_id == user.id).order_by(ReaderComment.created_at)).scalars().all()
            reactions = db.execute(select(ReaderReaction).where(ReaderReaction.project_id == project.id, ReaderReaction.user_id == user.id).order_by(ReaderReaction.created_at)).scalars().all()
            return jsonify({
                "comments": [reader_comment_payload(row) for row in rows],
                "progress": [
                    {"furthest": p.furthest, "chapters": p.chapters, "finished": bool(p.finished)}
                    for p in db.execute(select(ReaderProgress).where(ReaderProgress.project_id == project.id, ReaderProgress.user_id == user.id).order_by(ReaderProgress.updated_at)).scalars().all()
                ],
                "reactions": [{"id": r.id, "reaction": r.reaction, "quote": r.quote, "prefix": r.prefix, "suffix": r.suffix, "created_at": r.created_at.isoformat() + "Z"} for r in reactions],
            })
        row = db.get(ReaderComment, comment_id)
        if row and row.project_id == project.id and row.user_id == user.id:
            if request.method == "PATCH":
                row.resolved = 1 if (request.get_json(silent=True) or {}).get("resolved") else 0
            else:
                db.delete(row)
            db.commit()
        return jsonify({"status": "updated" if request.method == "PATCH" else "deleted"})
    finally:
        db.close()


@app.route("/api/projects/<int:project_id>/reader-reactions", methods=["DELETE"])
@api_login_required
def clear_reader_reactions(project_id):
    """The author clears readers' reactions, e.g. after revising."""
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        db.query(ReaderReaction).filter(ReaderReaction.project_id == project.id, ReaderReaction.user_id == user.id).delete()
        db.query(ReaderProgress).filter(ReaderProgress.project_id == project.id, ReaderProgress.user_id == user.id).delete()
        db.commit()
        return jsonify({"status": "cleared"})
    finally:
        db.close()


@app.route("/read/preview/<int:project_id>")
@app.route("/read/preview/<int:project_id>/")
def read_preview_page(project_id):
    return read_page("preview")


@app.route("/api/projects/<int:project_id>/reader-preview", methods=["GET"])
@api_login_required
def reader_preview(project_id):
    """The author's preview of the reader page, marked "Preview", nothing recorded."""
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        content = project.content or ""
        words = len(re.findall(r"[A-Za-z0-9](?:[A-Za-z0-9'’-]*[A-Za-z0-9])?", html_to_text(content)))
        payload = {"title": project.title or "Untitled manuscript", "html": reader_html(content), "words": words, "updated_at": iso(project.updated_at),
                   "reader": {"name": "Preview", "code": "0000-preview"}, "expires_at": None, "partial": False, "preview": True}
        return reader_response(payload, 200)
    finally:
        db.close()


@app.route("/read/<token>/")
@app.route("/read/<token>")
def read_page(token):
    response = make_response(frontend_page("read.html"))
    for key, value in READER_HEADERS.items():
        response.headers[key] = value
    response.headers["Content-Security-Policy"] = READER_PAGE_CSP
    response.headers["Permissions-Policy"] = "clipboard-read=(), clipboard-write=(self), display-capture=(), camera=(), microphone=()"
    return response


@app.route("/api/projects/<int:project_id>/snapshots/<int:snapshot_id>", methods=["GET", "DELETE"])
@api_login_required
def project_snapshot(project_id, snapshot_id):
    user = current_user()
    db = get_db()
    try:
        snapshot = db.execute(
            select(Snapshot).where(
                Snapshot.id == snapshot_id,
                Snapshot.project_id == project_id,
                Snapshot.user_id == user.id,
            )
        ).scalar_one_or_none()
        if not snapshot:
            return jsonify({"error": "Snapshot not found."}), 404
        if request.method == "DELETE":
            db.delete(snapshot)
            db.commit()
            return jsonify({"status": "deleted"})
        return jsonify({"snapshot": snapshot_payload(snapshot, include_content=True)})
    finally:
        db.close()


@app.route("/api/projects/<int:project_id>", methods=["GET"])
@api_login_required
def get_project(project_id):
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        return jsonify({"project": project_payload(project, include_content=True)})
    finally:
        db.close()


@app.route("/api/projects/by-slug/<slug>", methods=["GET"])
@api_login_required
def get_project_by_slug(slug):
    user = current_user()
    db = get_db()
    try:
        project = project_for_slug(db, slug, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        return jsonify({"project": project_payload(project, include_content=True)})
    finally:
        db.close()


@app.route("/api/projects/<int:project_id>", methods=["POST"])
@api_login_required
def save_project(project_id):
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404

        data = request.get_json(silent=True) or {}
        base = data.get("base_updated_at")
        if isinstance(base, str) and base and not data.get("force") and project.updated_at:
            try:
                base_time = datetime.fromisoformat(base.replace("Z", "+00:00")).replace(tzinfo=None)
                current_time = project.updated_at.replace(tzinfo=None)
                if (current_time - base_time).total_seconds() > 0.001:
                    return jsonify({"error": "This project was changed somewhere else.", "conflict": True, "updated_at": project.updated_at.isoformat()}), 409
            except ValueError:
                pass
        title = (data.get("title") or project.title).strip()[:160] or "Untitled manuscript"
        content = sanitize_html(data.get("content", project.content or ""))
        analysis = data.get("analysis")
        if isinstance(analysis, dict):
            project.analysis_json = json.dumps(analysis, ensure_ascii=False)

        if title != project.title:
            project.title = title
            project.slug = unique_slug(db, user.id, title, project.id)

        project.content = content
        project.updated_at = datetime.utcnow()
        db.commit()

        return jsonify({
            "status": "success",
            "updated_at": project.updated_at.isoformat(),
            "slug": project.slug,
            "url": project_link(project),
        })
    finally:
        db.close()


@app.route("/api/projects/<int:project_id>/analysis", methods=["POST"])
@api_login_required
def save_analysis(project_id):
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        data = request.get_json(silent=True) or {}
        analysis = data.get("analysis") or {}
        if not isinstance(analysis, dict):
            return jsonify({"error": "Invalid analysis payload."}), 400
        project.analysis_json = json.dumps(analysis, ensure_ascii=False)
        project.updated_at = datetime.utcnow()
        db.commit()
        return jsonify({"status": "success"})
    finally:
        db.close()


@app.route("/api/projects/<int:project_id>", methods=["DELETE"])
@api_login_required
def delete_project(project_id):
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404

        count = db.execute(
            select(Project.id).where(Project.user_id == user.id)
        ).all()
        if len(count) <= 1:
            return jsonify({"error": "Keep at least one project in your writing room."}), 400

        db.delete(project)
        db.commit()
        return jsonify({"status": "success"})
    finally:
        db.close()


@app.route("/api/projects/import", methods=["POST"])
@api_login_required
def import_project():
    user = current_user()
    filename = ""
    content = ""
    uploaded_file = request.files.get("file")
    if uploaded_file and uploaded_file.filename:
        try:
            filename, content = parse_uploaded_file(uploaded_file)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except Exception as exc:
            return jsonify({"error": f"Failed to read the manuscript: {exc}"}), 500
    else:
        data = request.get_json(silent=True) or {}
        filename = str(data.get("filename") or "").strip()[:255]
        content = str(data.get("content") or "")
        if not filename or not content:
            return jsonify({"error": "Choose a manuscript file first."}), 400
        if not re.search(r"\.(txt|md|markdown|docx|pdf)$", filename, re.IGNORECASE):
            return jsonify({"error": "Unsupported file type. Please use .docx, .pdf, .txt or .md."}), 400

    content = sanitize_html(content)
    title = str((request.get_json(silent=True) or {}).get("title") or "").strip()[:160] if not uploaded_file else ""
    if not title:
        title = Path(filename).stem.strip()[:160] or "Imported manuscript"

    db = get_db()
    try:
        project = Project(
            user_id=user.id,
            title=title,
            slug=unique_slug(db, user.id, title),
            source_filename=filename,
            content=content,
        )
        db.add(project)
        db.commit()
        db.refresh(project)
        return jsonify({"project": project_payload(project, include_content=True)}), 201
    finally:
        db.close()


@app.route("/api/projects/<int:project_id>/analyze", methods=["POST"])
@api_login_required
def analyse_project(project_id):
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        data = request.get_json(silent=True) or {}
        manuscript_text = data.get("text")
        if manuscript_text is None:
            manuscript_text = html_to_text(project.content)
        analysis = analyse_text(manuscript_text)
        project.analysis_json = json.dumps(analysis, ensure_ascii=False)
        project.updated_at = datetime.utcnow()
        db.commit()
        return jsonify(analysis)
    finally:
        db.close()


def html_to_pdf(content, title):
    output = io.BytesIO()
    document = SimpleDocTemplate(
        output,
        pagesize=LETTER,
        rightMargin=0.75 * inch,
        leftMargin=0.75 * inch,
        topMargin=0.7 * inch,
        bottomMargin=0.7 * inch,
        title=title,
    )
    styles = getSampleStyleSheet()
    body_style = styles["BodyText"]
    body_style.fontName = "Helvetica"
    body_style.fontSize = 11
    body_style.leading = 16
    body_style.spaceAfter = 9
    heading_styles = {
        "h1": styles["Heading1"],
        "h2": styles["Heading2"],
        "h3": styles["Heading3"],
        "h4": styles["Heading4"],
        "h5": styles["Heading5"],
        "h6": styles["Heading6"],
    }
    for style in heading_styles.values():
        style.fontName = "Helvetica-Bold"
        style.textColor = "#3f3027"
        style.spaceBefore = 10
        style.spaceAfter = 7

    class PdfBuilder(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=True)
            self.blocks = []
            self.current = []
            self.current_tag = "p"

        def flush(self):
            text = "".join(self.current).strip()
            if text:
                self.blocks.append((self.current_tag, text))
            self.current = []

        def handle_starttag(self, tag, attrs):
            tag = tag.lower()
            if tag in {"p", "div", "blockquote", "li", "h1", "h2", "h3", "h4", "h5", "h6"}:
                self.flush()
                self.current_tag = tag

        def handle_endtag(self, tag):
            if tag.lower() in {"p", "div", "blockquote", "li", "h1", "h2", "h3", "h4", "h5", "h6"}:
                self.flush()
                self.current_tag = "p"

        def handle_startendtag(self, tag, attrs):
            if tag.lower() == "br":
                self.current.append("<br/>")
            elif tag.lower() == "hr":
                self.flush()
                self.blocks.append(("hr", ""))

        def handle_data(self, data):
            if data:
                safe = data.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                safe = safe.encode("cp1252", "replace").decode("cp1252")
                self.current.append(safe)

    parser = PdfBuilder()
    parser.feed(content or "")
    parser.close()
    parser.flush()

    story = [Paragraph(title.encode("cp1252", "replace").decode("cp1252"), styles["Title"]), Spacer(1, 0.15 * inch)]
    for tag, text in parser.blocks:
        if tag == "hr":
            story.append(Spacer(1, 0.08 * inch))
            continue
        style = heading_styles.get(tag, body_style)
        story.append(Paragraph(text, style))
    if len(story) == 2:
        story.append(Paragraph("", body_style))
    document.build(story)
    output.seek(0)
    return output


def html_to_docx(content):
    class DocumentBuilder(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=True)
            self.document = docx.Document()
            self.paragraph = None
            self.bold = False
            self.italic = False
            self.underline = False
            self.strike = False

        def ensure_paragraph(self, style=None):
            if self.paragraph is None:
                self.paragraph = self.document.add_paragraph()
                if style:
                    try:
                        self.paragraph.style = style
                    except Exception:
                        pass
            return self.paragraph

        def finish(self):
            self.paragraph = None

        def handle_starttag(self, tag, attrs):
            tag = tag.lower()
            if tag in {"p", "div"}:
                self.finish()
                self.ensure_paragraph()
            elif tag == "blockquote":
                self.finish()
                self.ensure_paragraph("Intense Quote")
            elif tag in {"h1", "h2", "h3", "h4", "h5", "h6"}:
                self.finish()
                self.ensure_paragraph("Heading " + tag[1])
            elif tag == "li":
                self.finish()
                self.ensure_paragraph("List Bullet")
            elif tag in {"strong", "b"}:
                self.bold = True
            elif tag in {"em", "i"}:
                self.italic = True
            elif tag == "u":
                self.underline = True
            elif tag in {"s", "strike"}:
                self.strike = True

        def handle_endtag(self, tag):
            tag = tag.lower()
            if tag in {"p", "div", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "li"}:
                self.finish()
            elif tag in {"strong", "b"}:
                self.bold = False
            elif tag in {"em", "i"}:
                self.italic = False
            elif tag == "u":
                self.underline = False
            elif tag in {"s", "strike"}:
                self.strike = False

        def handle_startendtag(self, tag, attrs):
            if tag.lower() == "br":
                self.ensure_paragraph().add_run().add_break()
            elif tag.lower() == "hr":
                p = self.ensure_paragraph()
                p.paragraph_format.space_after = 0
                p.add_run("────────────────────────").italic = True
                self.finish()

        def handle_data(self, data):
            if not data:
                return
            run = self.ensure_paragraph().add_run(data)
            run.bold = self.bold
            run.italic = self.italic
            run.underline = self.underline
            run.font.strike = self.strike

    builder = DocumentBuilder()
    builder.feed(content or "")
    builder.close()
    if not builder.document.paragraphs:
        builder.document.add_paragraph("")
    output = io.BytesIO()
    builder.document.save(output)
    output.seek(0)
    return output


@app.route("/api/projects/<int:project_id>/export/<fmt>", methods=["GET"])
@api_login_required
def export_project(project_id, fmt):
    user = current_user()
    db = get_db()
    try:
        project = project_for_user(db, project_id, user.id)
        if not project:
            return jsonify({"error": "Project not found."}), 404
        safe_title = re.sub(r"[^A-Za-z0-9._-]+", "_", project.title).strip("_") or "manuscript"
        if fmt == "txt":
            return send_file(
                io.BytesIO(html_to_text(project.content).encode("utf-8")),
                mimetype="text/plain; charset=utf-8",
                as_attachment=True,
                download_name=f"{safe_title}.txt",
            )
        if fmt == "docx" and request.args.get("style") == "submission":
            return send_file(
                html_to_submission_docx(project.content, project.title, (request.args.get("author") or "")[:120]),
                mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                as_attachment=True,
                download_name=f"{safe_title}.submission.docx",
            )
        if fmt == "docx":
            return send_file(
                html_to_docx(project.content),
                mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                as_attachment=True,
                download_name=f"{safe_title}.docx",
            )
        if fmt == "pdf" and request.args.get("style") == "submission":
            return send_file(
                html_to_submission_pdf(project.content, project.title, (request.args.get("author") or "")[:120]),
                mimetype="application/pdf",
                as_attachment=True,
                download_name=f"{safe_title}.submission.pdf",
            )
        if fmt == "pdf":
            return send_file(
                html_to_pdf(project.content, project.title),
                mimetype="application/pdf",
                as_attachment=True,
                download_name=f"{safe_title}.pdf",
            )
        if fmt == "md":
            return send_file(
                io.BytesIO(html_to_markdown(project.content, project.title).encode("utf-8")),
                mimetype="text/markdown; charset=utf-8",
                as_attachment=True,
                download_name=f"{safe_title}.md",
            )
        if fmt == "epub":
            modified = project.updated_at.replace(tzinfo=timezone.utc) if project.updated_at else None
            return send_file(
                html_to_epub(project.content, project.title, seed=f"project-{project.id}", modified=modified, author=(request.args.get("author") or "").strip()[:120]),
                mimetype="application/epub+zip",
                as_attachment=True,
                download_name=f"{safe_title}.epub",
            )
        return jsonify({"error": "Unknown export format. Please use docx, epub, md, pdf, or txt."}), 400
    finally:
        db.close()


@app.route("/analyze", methods=["POST"])
@api_login_required
def legacy_analyse():
    if "file" in request.files and request.files["file"].filename:
        try:
            _, content = parse_uploaded_file(request.files["file"])
            value = html_to_text(content)
        except Exception as exc:
            return jsonify({"error": f"Failed to read file: {exc}"}), 500
    else:
        value = request.form.get("text", "")
    return jsonify(analyse_text(value))


# Browser scripts and other static files in public/ (analysis.js,
# editor-tools.js, editor-extras.js, theme.js, ...). Pages are served by the
# routes above; only real files with a static extension are served here.
STATIC_EXTENSIONS = {".js", ".mjs", ".css", ".png", ".jpg", ".svg", ".ico", ".webp", ".woff2", ".txt"}


@app.route("/<path:filename>", methods=["GET"])
def public_file(filename):
    if Path(filename).suffix.lower() not in STATIC_EXTENSIONS:
        abort(404)
    response = send_from_directory(PUBLIC_DIR, filename)
    if filename.endswith((".js", ".mjs")):
        response.headers["Content-Type"] = "text/javascript; charset=utf-8"
    return response


migrate_schema()

if __name__ == "__main__":
    app.run(debug=True)