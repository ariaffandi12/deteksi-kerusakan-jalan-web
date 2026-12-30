import base64
import csv
import io
import json
import mimetypes
import os
import sqlite3
import urllib.parse
import zipfile
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
DATA_DIR = os.path.join(BASE_DIR, "data")
UPLOAD_DIR = os.path.join(BASE_DIR, "uploads")
MODELS_DIR = os.path.join(BASE_DIR, "models")
DB_PATH = os.path.join(DATA_DIR, "road_damage.db")

for d in (STATIC_DIR, DATA_DIR, UPLOAD_DIR, MODELS_DIR):
    os.makedirs(d, exist_ok=True)

VALID_CLASSES = ("D00", "D10", "D20", "D40", "Tidak Ada Kerusakan")
CLASS_TO_ID = {"D00": 0, "D10": 1, "D20": 2, "D40": 3, "Tidak Ada Kerusakan": -1}


def init_db():
    conn = sqlite3.connect(DB_PATH)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS captures (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            filename TEXT NOT NULL,
            group_type TEXT NOT NULL,
            damage_class TEXT NOT NULL,
            heuristic_class TEXT,
            heuristic_conf REAL,
            heuristic_reason TEXT,
            latitude REAL,
            longitude REAL,
            accuracy REAL,
            gps_source TEXT NOT NULL,
            maps_url TEXT,
            captured_at TEXT NOT NULL
        )
        """
    )
    conn.commit()
    conn.close()


def get_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


class AppHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        print(f"[{datetime.now().strftime('%H:%M:%S')}] {self.address_string()} - {format % args}")

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, filepath, as_attachment=False, download_name=None):
        if not os.path.isfile(filepath):
            self.send_json(404, {"error": "File tidak ditemukan"})
            return
        ctype, _ = mimetypes.guess_type(filepath)
        ctype = ctype or "application/octet-stream"
        with open(filepath, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if as_attachment and download_name:
            self.send_header("Content-Disposition", f'attachment; filename="{download_name}"')
        self.end_headers()
        self.wfile.write(data)

    def read_json_body(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/" or path == "/index.html":
            self.send_file(os.path.join(STATIC_DIR, "index.html"))
            return
        if path in ("/styles.css", "/app.js"):
            self.send_file(os.path.join(STATIC_DIR, path.lstrip("/")))
            return
        if path.startswith("/static/"):
            rel = path[len("/static/"):].lstrip("/")
            safe = os.path.normpath(os.path.join(STATIC_DIR, rel))
            if not safe.startswith(STATIC_DIR):
                self.send_json(403, {"error": "Akses ditolak"})
                return
            self.send_file(safe)
            return
        if path.startswith("/uploads/"):
            rel = path[len("/uploads/"):].lstrip("/")
            safe = os.path.normpath(os.path.join(UPLOAD_DIR, rel))
            if not safe.startswith(UPLOAD_DIR):
                self.send_json(403, {"error": "Akses ditolak"})
                return
            self.send_file(safe)
            return
        if path == "/api/model-status":
            models = [f for f in os.listdir(MODELS_DIR) if f.endswith((".onnx", ".tflite", ".json"))]
            self.send_json(200, {"has_trained_model": len(models) > 0, "models": models})
            return
        if path == "/api/captures":
            conn = get_conn()
            rows = conn.execute("SELECT * FROM captures ORDER BY id DESC").fetchall()
            conn.close()
            items = [dict(r) for r in rows]
            self.send_json(200, {"items": items, "total": len(items), "target": 20})
            return
        if path == "/api/export":
            self.handle_export()
            return

        self.send_json(404, {"error": "Endpoint tidak ditemukan"})

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/captures":
            self.handle_create_capture()
            return
        self.send_json(404, {"error": "Endpoint tidak ditemukan"})

    def do_PATCH(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.startswith("/api/captures/"):
            cid = parsed.path.split("/")[-1]
            if not cid.isdigit():
                self.send_json(400, {"error": "ID tidak valid"})
                return
            body = self.read_json_body()
            new_group = body.get("group_type")
            if new_group not in ("Dataset", "Pembanding"):
                self.send_json(400, {"error": "Kelompok harus Dataset atau Pembanding"})
                return
            conn = get_conn()
            cur = conn.execute("UPDATE captures SET group_type = ? WHERE id = ?", (new_group, int(cid)))
            conn.commit()
            row = conn.execute("SELECT * FROM captures WHERE id = ?", (int(cid),)).fetchone()
            conn.close()
            if cur.rowcount == 0 or row is None:
                self.send_json(404, {"error": "Data tidak ditemukan"})
                return
            self.send_json(200, {"item": dict(row)})
            return
        self.send_json(404, {"error": "Endpoint tidak ditemukan"})

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.startswith("/api/captures/"):
            cid = parsed.path.split("/")[-1]
            if not cid.isdigit():
                self.send_json(400, {"error": "ID tidak valid"})
                return
            conn = get_conn()
            row = conn.execute("SELECT filename FROM captures WHERE id = ?", (int(cid),)).fetchone()
            if row is None:
                conn.close()
                self.send_json(404, {"error": "Data tidak ditemukan"})
                return
            conn.execute("DELETE FROM captures WHERE id = ?", (int(cid),))
            conn.commit()
            conn.close()
            fpath = os.path.join(UPLOAD_DIR, row["filename"])
            if os.path.isfile(fpath):
                os.remove(fpath)
            self.send_json(200, {"deleted": int(cid)})
            return
        self.send_json(404, {"error": "Endpoint tidak ditemukan"})

    def handle_create_capture(self):
        try:
            data = self.read_json_body()
            img_b64 = data.get("image_base64", "")
            damage_class = data.get("damage_class", "")
            if damage_class not in VALID_CLASSES:
                self.send_json(400, {"error": "Kelas kerusakan tidak valid"})
                return
            if "," in img_b64:
                header, img_b64 = img_b64.split(",", 1)
                ext = ".png" if "png" in header.lower() else ".jpg"
            else:
                ext = ".jpg"

            if not img_b64:
                self.send_json(400, {"error": "Citra wajib dilampirkan"})
                return

            img_bytes = base64.b64decode(img_b64)
            ts = datetime.now()
            fname = f"road_{ts.strftime('%Y%m%d_%H%M%S_%f')[:19]}{ext}"
            with open(os.path.join(UPLOAD_DIR, fname), "wb") as f:
                f.write(img_bytes)

            group_type = data.get("group_type")
            if group_type not in ("Dataset", "Pembanding"):
                group_type = "Pembanding" if damage_class == "Tidak Ada Kerusakan" else "Dataset"

            lat = data.get("latitude")
            lon = data.get("longitude")
            acc = data.get("accuracy")
            gps_source = data.get("gps_source", "none")
            maps_url = f"https://maps.google.com/?q={lat},{lon}" if (lat is not None and lon is not None) else ""
            captured_at = ts.isoformat(timespec="seconds")

            conn = get_conn()
            cur = conn.execute(
                """
                INSERT INTO captures (
                    filename, group_type, damage_class, heuristic_class, heuristic_conf,
                    heuristic_reason, latitude, longitude, accuracy, gps_source, maps_url, captured_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    fname,
                    group_type,
                    damage_class,
                    data.get("heuristic_class"),
                    data.get("heuristic_conf"),
                    data.get("heuristic_reason"),
                    lat,
                    lon,
                    acc,
                    gps_source,
                    maps_url,
                    captured_at,
                ),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM captures WHERE id = ?", (cur.lastrowid,)).fetchone()
            conn.close()
            self.send_json(201, {"item": dict(row)})
        except Exception as e:
            self.send_json(500, {"error": f"Gagal menyimpan data: {e}"})

    def handle_export(self):
        conn = get_conn()
        rows = conn.execute("SELECT * FROM captures ORDER BY id ASC").fetchall()
        conn.close()
        if not rows:
            self.send_json(400, {"error": "Belum ada data foto untuk diekspor. Ambil minimal 1 foto terlebih dahulu."})
            return

        now_str = datetime.now().strftime("%Y%m%d_%H%M%S")
        zip_name = f"dataset_kerusakan_jalan_{now_str}.zip"
        buf = io.BytesIO()

        counts_cls = {c: 0 for c in VALID_CLASSES}
        counts_grp = {"Dataset": 0, "Pembanding": 0}

        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            csv_io = io.StringIO()
            writer = csv.writer(csv_io)
            writer.writerow([
                "id", "nama_file", "kelompok", "kelas", "latitude", "longitude",
                "akurasi_meter", "sumber_gps", "waktu_ambil", "tautan_maps"
            ])

            for r in rows:
                fname = r["filename"]
                fpath = os.path.join(UPLOAD_DIR, fname)
                if os.path.isfile(fpath):
                    zf.write(fpath, arcname=f"images/{fname}")

                stem = os.path.splitext(fname)[0]
                cls_name = r["damage_class"]
                cls_id = CLASS_TO_ID.get(cls_name, -1)
                lbl_content = f"{cls_id} {cls_name}\n"
                zf.writestr(f"labels/{stem}.txt", lbl_content)

                counts_cls[cls_name] = counts_cls.get(cls_name, 0) + 1
                counts_grp[r["group_type"]] = counts_grp.get(r["group_type"], 0) + 1

                writer.writerow([
                    r["id"], fname, r["group_type"], cls_name,
                    r["latitude"] if r["latitude"] is not None else "",
                    r["longitude"] if r["longitude"] is not None else "",
                    r["accuracy"] if r["accuracy"] is not None else "",
                    r["gps_source"], r["captured_at"], r["maps_url"] or ""
                ])

            zf.writestr("metadata.csv", csv_io.getvalue().encode("utf-8-sig"))

            readme = (
                f"RINGKASAN EKSPOR DATA UJI KERUSAKAN JALAN\n"
                f"==========================================\n"
                f"Waktu Ekspor     : {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n"
                f"Total Citra      : {len(rows)}\n"
                f"Kelompok Dataset : {counts_grp.get('Dataset', 0)}\n"
                f"Kelompok Pembanding: {counts_grp.get('Pembanding', 0)}\n\n"
                f"Sebaran Kelas:\n"
                + "\n".join(f"- {k}: {v} citra" for k, v in counts_cls.items())
                + "\n\nStruktur Folder:\n"
                "- images/      : File citra asli\n"
                "- labels/      : Label kelas per citra (.txt)\n"
                "- metadata.csv : Tabel koordinat GPS, akurasi, kelas, waktu, dan tautan Google Maps\n"
            )
            zf.writestr("README.txt", readme.encode("utf-8"))

        zip_bytes = buf.getvalue()
        self.send_response(200)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Disposition", f'attachment; filename="{zip_name}"')
        self.send_header("Content-Length", str(len(zip_bytes)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(zip_bytes)


if __name__ == "__main__":
    init_db()
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), AppHandler)
    print(f"Server berjalan di http://localhost:{port}")
    server.serve_forever()
