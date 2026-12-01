"""The scanned-document index: OCR, chunks and hybrid search for HxSnap's read_notes.

Scanned and faxed documents (Epic's Media tab, Oracle Health Document Imaging) reach the EHR
as DocumentReferences whose content is a PDF or image with no text. This service finds them in
the FHIR server, reads each page once (Tesseract; a page it reads poorly goes to a vision model
when OCR_FALLBACK=claude), splits the text into chunks, embeds them with a small local model and
stores pages, chunks and vectors in PostgreSQL with pgvector. HxSnap's Worker asks it for a
patient's documents (whole text per page, for the quote check), for passages that match a
question in other words (lexical and semantic search, merged), and for page images.

Synthetic data only. Listens on 127.0.0.1 only (LISTEN); no authentication.

    GET  /health                      what is indexed
    POST /ingest        {patient?}    index new documents now (also runs every INGEST_EVERY s)
    GET  /patients/<id>/docs          every indexed document: per-page text, OCR confidence
    POST /search        {patient, query, k?}   hybrid search, one patient
    GET  /pages/<doc id>/<n>.png      a page image
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import traceback
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
from fastembed import TextEmbedding

FHIR = os.environ.get("FHIR_URL", "http://hapi:8080/fhir").rstrip("/")
DB = os.environ["DATABASE_URL"]
EMBED_MODEL = os.environ.get("EMBED_MODEL", "BAAI/bge-small-en-v1.5")
DIM = 384
MIN_CONF = float(os.environ.get("OCR_MIN_CONF", "80"))  # Tesseract's mean word confidence, 0-100
FALLBACK = os.environ.get("OCR_FALLBACK", "none")  # "claude": re-read poor pages with a vision model
OCR_MODEL = os.environ.get("OCR_MODEL", "claude-opus-5-5")
# Page segmentation: 4 reads each line across the page, which keeps a form's question with its
# answer (3, Tesseract's default, splits a form into a column of questions and one of answers).
PSM = os.environ.get("OCR_PSM", "4")
INGEST_EVERY = int(os.environ.get("INGEST_EVERY", "60"))
SCAN_TYPES = ("application/pdf", "image/png", "image/jpeg", "image/tiff")
CHUNK_WORDS, OVERLAP = 120, 25

embedder = TextEmbedding(model_name=EMBED_MODEL, cache_dir="/models")
lock = threading.Lock()  # one ingest at a time

SCHEMA = f"""
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS documents (
  ref text PRIMARY KEY, patient text NOT NULL, title text, service_date text, filed text,
  pages int, mean_conf real, engines text, content_hash text, indexed_at timestamptz DEFAULT now());
CREATE INDEX IF NOT EXISTS documents_patient ON documents (patient);
CREATE INDEX IF NOT EXISTS documents_hash ON documents (content_hash);
CREATE TABLE IF NOT EXISTS pages (
  ref text REFERENCES documents ON DELETE CASCADE, n int, text text NOT NULL, conf real, engine text,
  png bytea, PRIMARY KEY (ref, n));
CREATE TABLE IF NOT EXISTS chunks (
  id bigserial PRIMARY KEY, ref text REFERENCES documents ON DELETE CASCADE, patient text NOT NULL,
  page int, text text NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', text)) STORED,
  embedding vector({DIM}) NOT NULL);
CREATE INDEX IF NOT EXISTS chunks_patient ON chunks (patient);
CREATE INDEX IF NOT EXISTS chunks_tsv ON chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS chunks_embedding ON chunks USING hnsw (embedding vector_cosine_ops);
"""


def db():
    return psycopg.connect(DB, autocommit=True)


def fhir(path):
    with urllib.request.urlopen(urllib.request.Request(path if path.startswith("http") else f"{FHIR}/{path}", headers={"Accept": "application/fhir+json", "Cache-Control": "no-cache"}), timeout=120) as r:
        return json.load(r)


def vec(v):
    return "[" + ",".join(f"{x:.6f}" for x in v) + "]"


# ------------------------------------------------------------------ OCR

def ocr_page(png_path):
    """Tesseract's text and mean word confidence for one page image."""
    tsv = subprocess.run(["tesseract", png_path, "stdout", "--psm", PSM, "tsv"], capture_output=True, text=True, check=True).stdout
    confs = [float(r.split("\t")[10]) for r in tsv.splitlines()[1:] if len(r.split("\t")) > 11 and r.split("\t")[11].strip() and float(r.split("\t")[10]) >= 0]
    text = subprocess.run(["tesseract", png_path, "stdout", "--psm", PSM], capture_output=True, text=True, check=True).stdout
    return text.strip(), (sum(confs) / len(confs) if confs else 0.0)


TRANSCRIBE = ("Transcribe this scanned page of a medical record exactly as written, line by line, keeping the "
              "original wording, abbreviations, checkbox marks ([x] or [ ]) and handwriting. Write [illegible] for "
              "words you cannot read. Do not correct, summarize or add anything. Output only the transcription.")


def vision_page(png_bytes):
    """A page read by a vision model, for pages Tesseract reads poorly (handwriting, bad faxes)."""
    import anthropic  # only when the fallback is on

    client = anthropic.Anthropic()
    response = client.messages.create(
        model=OCR_MODEL,
        max_tokens=4000,
        messages=[{"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": base64.standard_b64encode(png_bytes).decode()}},
            {"type": "text", "text": TRANSCRIBE},
        ]}],
    )
    return "".join(b.text for b in response.content if b.type == "text").strip()


def pages_of(data, content_type):
    """Page images (PNG bytes at 200 dpi) of a PDF or image."""
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "doc")
        open(src, "wb").write(data)
        if content_type == "application/pdf":
            subprocess.run(["pdftoppm", "-r", "200", "-png", src, os.path.join(tmp, "p")], check=True)
        else:  # an image, or a multi-page TIFF
            from PIL import Image, ImageSequence

            for i, frame in enumerate(ImageSequence.Iterator(Image.open(src)), 1):
                frame.convert("RGB").save(os.path.join(tmp, f"p-{i}.png"))
        files = sorted((f for f in os.listdir(tmp) if f.startswith("p")), key=lambda f: int(re.findall(r"\d+", f)[-1]))
        return [open(os.path.join(tmp, f), "rb").read() for f in files]


def read_pages(images):
    out = []
    for png in images:
        with tempfile.NamedTemporaryFile(suffix=".png") as f:
            f.write(png)
            f.flush()
            text, conf = ocr_page(f.name)
        engine = "tesseract"
        if conf < MIN_CONF and FALLBACK == "claude" and os.environ.get("ANTHROPIC_API_KEY"):
            try:
                text, engine = vision_page(png), f"vision ({OCR_MODEL})"
            except Exception as e:  # keep Tesseract's text; the low confidence is still shown
                print("vision fallback failed:", e)
        out.append({"text": text, "conf": round(conf, 1), "engine": engine, "png": png})
    return out


# ------------------------------------------------------------------ chunks

def chunks(pages):
    """About CHUNK_WORDS words each, split at paragraphs, overlapping by OVERLAP words, never across pages."""
    for n, p in enumerate(pages, 1):
        words, cur = [], []
        for para in re.split(r"\n\s*\n", p["text"]):
            w = para.split()
            if cur and len(cur) + len(w) > CHUNK_WORDS:
                words.append(cur)
                cur = cur[-OVERLAP:]
            cur += w
        if cur:
            words.append(cur)
        for c in words:
            yield n, " ".join(c)


# ------------------------------------------------------------------ ingest

def scanned(doc):
    for c in doc.get("content", []):
        a = c.get("attachment", {})
        if a.get("contentType", "").split(";")[0] in SCAN_TYPES:
            return a
    return None


def attachment_bytes(a):
    if a.get("data"):
        return base64.b64decode(a["data"])
    if a.get("url"):  # a Binary on the FHIR server
        b = fhir(a["url"] if a["url"].startswith("http") else a["url"])
        return base64.b64decode(b["data"])
    return None


def ingest(patient=None):
    """Index every scanned DocumentReference not indexed yet (for one patient, or all)."""
    done = 0
    with lock, db() as conn:
        have = {r[0] for r in conn.execute("SELECT ref FROM documents")}
        url = "DocumentReference?_count=100&_elements=id" + (f"&patient={patient}" if patient else "")
        url += "&contenttype=" + ",".join(SCAN_TYPES)
        while url:
            bundle = fhir(url)
            for e in bundle.get("entry", []):
                ref = f"DocumentReference/{e['resource']['id']}"
                if ref in have:
                    continue
                doc = fhir(ref)
                a = scanned(doc)
                data = a and attachment_bytes(a)
                if not data:
                    continue
                t0 = time.time()
                pages = read_pages(pages_of(data, a["contentType"].split(";")[0]))
                pid = doc.get("subject", {}).get("reference", "").split("/")[-1]
                title = doc.get("description") or a.get("title") or doc.get("type", {}).get("text") or "Scanned document"
                service = (doc.get("context", {}).get("period", {}) or {}).get("start", doc.get("date", ""))[:10]
                texts = list(chunks(pages))
                vectors = list(embedder.passage_embed([t for _, t in texts])) if texts else []
                conn.execute(
                    "INSERT INTO documents (ref, patient, title, service_date, filed, pages, mean_conf, engines, content_hash) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                    (ref, pid, title, service, doc.get("date", "")[:10], len(pages), sum(p["conf"] for p in pages) / len(pages),
                     ",".join(sorted({p["engine"] for p in pages})), hashlib.sha256(data).hexdigest()))
                for n, p in enumerate(pages, 1):
                    conn.execute("INSERT INTO pages (ref, n, text, conf, engine, png) VALUES (%s,%s,%s,%s,%s,%s)", (ref, n, p["text"], p["conf"], p["engine"], p["png"]))
                for (n, t), v in zip(texts, vectors):
                    conn.execute("INSERT INTO chunks (ref, patient, page, text, embedding) VALUES (%s,%s,%s,%s,%s::vector)", (ref, pid, n, t, vec(v)))
                done += 1
                print(f"indexed {ref}: {len(pages)} page(s), OCR {[p['conf'] for p in pages]}, {[p['engine'] for p in pages]}, {len(texts)} chunks, {time.time() - t0:.1f}s", flush=True)
            url = next((l["url"] for l in bundle.get("link", []) if l["relation"] == "next"), None)
    return done


def ingest_loop():
    while True:
        try:
            ingest()
        except Exception:
            traceback.print_exc()
        time.sleep(INGEST_EVERY)


# ------------------------------------------------------------------ queries

def docs(patient):
    with db() as conn:
        out = []
        for ref, title, service, filed, n, conf, engines in conn.execute(
                "SELECT ref, title, service_date, filed, pages, mean_conf, engines FROM documents WHERE patient=%s ORDER BY service_date DESC", (patient,)):
            pages = [{"n": p[0], "text": p[1], "conf": p[2], "engine": p[3]} for p in conn.execute("SELECT n, text, conf, engine FROM pages WHERE ref=%s ORDER BY n", (ref,))]
            out.append({"ref": ref, "title": title, "date": service, "filed": filed, "pages": pages, "mean_conf": conf, "engines": engines})
        return out


def search(patient, query, k=8):
    """Lexical (full text, any word) and semantic (cosine) rankings, merged by reciprocal rank."""
    words = re.findall(r"[A-Za-z0-9]+", query)
    qv = vec(next(iter(embedder.query_embed(query))))
    with db() as conn:
        lexical = [r[0] for r in conn.execute(
            "SELECT id FROM chunks WHERE patient=%s AND tsv @@ to_tsquery('english', %s) ORDER BY ts_rank_cd(tsv, to_tsquery('english', %s)) DESC LIMIT 20",
            (patient, " | ".join(words), " | ".join(words)))] if words else []
        semantic = [r[0] for r in conn.execute(
            "SELECT id FROM chunks WHERE patient=%s ORDER BY embedding <=> %s::vector LIMIT 20", (patient, qv))]
        score = {}
        for ranks in (lexical, semantic):
            for i, cid in enumerate(ranks):
                score[cid] = score.get(cid, 0) + 1 / (60 + i)
        best = sorted(score, key=score.get, reverse=True)[:k]
        rows = {r[0]: r for r in conn.execute(
            "SELECT c.id, c.ref, c.page, c.text, d.title, d.service_date, p.conf, p.engine FROM chunks c JOIN documents d USING (ref) JOIN pages p ON p.ref=c.ref AND p.n=c.page WHERE c.id = ANY(%s)", (best,))}
        return [{"ref": rows[c][1], "page": rows[c][2], "text": rows[c][3], "title": rows[c][4], "date": rows[c][5], "conf": rows[c][6], "engine": rows[c][7],
                 "score": round(score[c], 4), "lexical_rank": lexical.index(c) + 1 if c in lexical else None,
                 "semantic_rank": semantic.index(c) + 1 if c in semantic else None} for c in best if c in rows]


# ------------------------------------------------------------------ HTTP

class Handler(BaseHTTPRequestHandler):
    def send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def do_GET(self):
        try:
            if self.path == "/health":
                with db() as conn:
                    d, p, c = conn.execute("SELECT (SELECT count(*) FROM documents), (SELECT count(*) FROM pages), (SELECT count(*) FROM chunks)").fetchone()
                return self.send(200, {"ok": True, "documents": d, "pages": p, "chunks": c, "embed_model": EMBED_MODEL, "ocr_fallback": FALLBACK})
            m = re.fullmatch(r"/patients/([0-9a-f-]{36})/docs", self.path)
            if m:
                return self.send(200, {"docs": docs(m[1])})
            m = re.fullmatch(r"/pages/([0-9a-f-]{36})/(\d+)\.png", self.path)
            if m:
                with db() as conn:
                    row = conn.execute("SELECT png FROM pages WHERE ref=%s AND n=%s", (f"DocumentReference/{m[1]}", int(m[2]))).fetchone()
                return self.send(200, bytes(row[0]), "image/png") if row else self.send(404, {"error": "not_found"})
            self.send(404, {"error": "not_found"})
        except Exception as e:
            traceback.print_exc()
            self.send(500, {"error": str(e)[:300]})

    def do_POST(self):
        try:
            b = self.body()
            if self.path == "/ingest":
                return self.send(200, {"indexed": ingest(b.get("patient"))})
            if self.path == "/search":
                if not re.fullmatch(r"[0-9a-f-]{36}", str(b.get("patient", ""))) or not str(b.get("query", "")).strip():
                    return self.send(400, {"error": "patient and query are required"})
                return self.send(200, {"results": search(b["patient"], str(b["query"])[:500], min(int(b.get("k", 8)), 20))})
            self.send(404, {"error": "not_found"})
        except Exception as e:
            traceback.print_exc()
            self.send(500, {"error": str(e)[:300]})

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    for attempt in range(30):
        try:
            with db() as conn:
                conn.execute(SCHEMA)
            break
        except psycopg.OperationalError:
            time.sleep(2)
    threading.Thread(target=ingest_loop, daemon=True).start()
    host, port = os.environ.get("LISTEN", "127.0.0.1:8793").rsplit(":", 1)
    print(f"docindex listening on {host}:{port}", flush=True)
    ThreadingHTTPServer((host, int(port)), Handler).serve_forever()
