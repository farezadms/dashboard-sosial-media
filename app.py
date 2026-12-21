import os
import re
import sys
import json
import time
import uuid
import shutil
import threading
import mimetypes
import subprocess
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone, timedelta
from flask import Flask, render_template, request, jsonify, send_file, abort
import requests

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
SAMPLE_MEDIA_DIR = os.path.join(BASE_DIR, "sample_media")
MEDIA_VAULT_DIR = os.path.join(DATA_DIR, "media_vault")
UPLOADED_MEDIA_DIR = os.path.join(DATA_DIR, "uploaded_media")
CONFIG_FILE = os.path.join(DATA_DIR, "config.json")
POSTS_FILE = os.path.join(DATA_DIR, "posts.json")

GRAPH_API_BASE = "https://graph.facebook.com/v21.0"

ALLOWED_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic",
    ".mp4", ".mov", ".m4v", ".avi", ".webm", ".mkv"
}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".avi", ".webm", ".mkv"}

WIT_TZ = timezone(timedelta(hours=9))
DATA_LOCK = threading.Lock()
PUBLISHING_IDS = set()
PUBLISH_LOCK = threading.Lock()
SCHEDULER_STARTED_AT = ""
SCHEDULER_LAST_TICK = ""

os.makedirs(DATA_DIR, exist_ok=True)
os.makedirs(SAMPLE_MEDIA_DIR, exist_ok=True)
os.makedirs(MEDIA_VAULT_DIR, exist_ok=True)
os.makedirs(UPLOADED_MEDIA_DIR, exist_ok=True)

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 250 * 1024 * 1024  # 250 MB untuk upload multi-file/video jarak jauh


@app.after_request
def add_api_cache_headers(resp):
    if request.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return resp


def now_wit():
    return datetime.now(WIT_TZ)


def now_wit_str():
    return now_wit().strftime("%Y-%m-%d %H:%M:%S WIT")


def parse_ig_timestamp_to_wit(ts_str):
    if not ts_str:
        dt = now_wit()
        return dt.strftime("%Y-%m-%d"), dt.strftime("%H:%M"), dt.strftime("%Y-%m-%d %H:%M:%S WIT")
    try:
        cleaned = ts_str.replace("Z", "+00:00")
        if len(cleaned) >= 5 and (cleaned[-5] in "+-") and cleaned[-3] != ":":
            cleaned = cleaned[:-2] + ":" + cleaned[-2:]
        dt_utc = datetime.fromisoformat(cleaned)
        if dt_utc.tzinfo is None:
            dt_utc = dt_utc.replace(tzinfo=timezone.utc)
        dt_wit = dt_utc.astimezone(WIT_TZ)
        return (
            dt_wit.strftime("%Y-%m-%d"),
            dt_wit.strftime("%H:%M"),
            dt_wit.strftime("%Y-%m-%d %H:%M:%S WIT")
        )
    except Exception:
        dt = now_wit()
        return dt.strftime("%Y-%m-%d"), dt.strftime("%H:%M"), dt.strftime("%Y-%m-%d %H:%M:%S WIT")



def extract_short_title(caption, fallback_label):
    if not caption or not caption.strip():
        return fallback_label
    lines = [ln.strip() for ln in caption.strip().splitlines() if ln.strip()]
    skip_patterns = (
        r"^yth\.?\s*(bpk|bapak|ibu)",
        r"^assalamu",
        r"^salam\s",
        r"^selamat\s+(pagi|siang|sore|malam)",
        r"^#"
    )
    chosen = ""
    for ln in lines:
        low = ln.lower()
        if any(re.match(pat, low) for pat in skip_patterns):
            continue
        cleaned = re.sub(r"#\S+", "", ln).strip(" :-|")
        if len(cleaned) >= 4:
            chosen = cleaned
            break
    if not chosen:
        chosen = re.sub(r"#\S+", "", lines[0]).strip(" :-|") or fallback_label
    if len(chosen) > 48:
        chosen = chosen[:45].rstrip() + "..."
    return chosen


def calc_ig_er(likes, comments, followers_count):
    if not followers_count or followers_count <= 0:
        return 0.0
    return round((((likes or 0) + (comments or 0)) / followers_count) * 100.0, 2)



def is_schedule_passed_wit(date_str, time_str):
    try:
        dt = datetime.strptime(f"{date_str} {time_str}", "%Y-%m-%d %H:%M").replace(tzinfo=WIT_TZ)
        return dt <= now_wit()
    except Exception:
        return False


def is_within_24h_wit(date_str, time_str):
    """Returns True if the post's WIT timestamp is less than 24 hours old."""
    try:
        dt = datetime.strptime(f"{date_str} {time_str or '00:00'}", "%Y-%m-%d %H:%M").replace(tzinfo=WIT_TZ)
        diff = (now_wit() - dt).total_seconds()
        return diff < 86400
    except Exception:
        return True


def read_json(path, default_val):
    if not os.path.exists(path):
        write_json(path, default_val)
        return default_val
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default_val


def write_json(path, data):
    tmp_path = f"{path}.{uuid.uuid4().hex[:6]}.tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp_path, path)


def read_all_records():
    with DATA_LOCK:
        raw = read_json(POSTS_FILE, [])
        return raw if isinstance(raw, list) else []


def split_posts_and_snapshots(records):
    posts = []
    preserved = []
    for r in records:
        if isinstance(r, dict) and str(r.get("id", "")).startswith("__"):
            preserved.append(r)
        elif isinstance(r, dict):
            if not r.get("platform"):
                r["platform"] = "instagram"
            if r.get("platform") == "instagram":
                posts.append(r)
            else:
                preserved.append(r)
    return posts, preserved


def save_posts_and_snapshots(posts, preserved):
    with DATA_LOCK:
        out = list(posts) + list(preserved or [])
        write_json(POSTS_FILE, out)


def get_config_data():
    default_cfg = {
        "api_username": "",
        "ig_user_id": "",
        "api_key": "",
        "ig_display_handle": "stageof.saumlaki",
        "followers_count": 0,
        "default_folder": SAMPLE_MEDIA_DIR,
        "api_valid": None,
        "last_checked": "",
        "last_synced": "",
        "daily_profile_views": {},
        "telegram_enabled": False,
        "telegram_notify_publish": True,
        "telegram_notify_token": True,
        "telegram_bot_token": "",
        "telegram_chat_id": "",
        "telegram_template": "REMINDER\nBesok adalah {penanda} ({tanggal}), material postingan belum dibuat/terjadwal. Harap bisa ditindaklanjuti.",
        "telegram_sent_log": {},
        "token_expires_at": "",
        "ui_style": "default",
        "liquid_glass_opacity": 35,
        "color_palette": "default"
    }
    cfg = read_json(CONFIG_FILE, default_cfg)
    for k, v in default_cfg.items():
        if k not in cfg:
            cfg[k] = v
    if not cfg.get("default_folder"):
        cfg["default_folder"] = SAMPLE_MEDIA_DIR
    if not cfg.get("ig_display_handle") or cfg.get("ig_display_handle") == "@insta_manager":
        cfg["ig_display_handle"] = "stageof.saumlaki"
    return cfg


def resolve_folder(folder_path):
    if not folder_path or folder_path.strip() == "SAMPLE_MEDIA":
        return SAMPLE_MEDIA_DIR
    cleaned = folder_path.strip().strip('"').strip("'")
    if not os.path.isabs(cleaned):
        candidate = os.path.normpath(os.path.join(BASE_DIR, cleaned))
        if os.path.exists(candidate):
            return candidate
    return os.path.normpath(cleaned)


def get_post_vault_abs(post_or_id):
    if isinstance(post_or_id, dict):
        vrel = (post_or_id.get("vault_dir") or "").strip()
        if vrel:
            return os.path.normpath(os.path.join(BASE_DIR, vrel))
        pid = post_or_id.get("id", "")
    else:
        pid = str(post_or_id or "")
    if not pid:
        return ""
    return os.path.normpath(os.path.join(MEDIA_VAULT_DIR, pid))


def resolve_post_media_folder(post):
    """Prefers portable local media vault if present, falls back to original folder_path."""
    vabs = get_post_vault_abs(post)
    if vabs and os.path.isdir(vabs):
        return vabs
    return resolve_folder(post.get("folder_path", ""))


def sync_post_media_to_vault(post_id, source_folder, media_files, story_media_files):
    """
    Duplicates selected media files into data/media_vault/<post_id>/ so the whole app folder
    is 100% portable to another PC and resilient even if the original source folder is deleted.
    """
    needed = []
    for fn in list(media_files or []) + list(story_media_files or []):
        if fn and fn not in needed and "/" not in fn and "\\" not in fn and ".." not in fn:
            needed.append(fn)
    if not needed:
        return ""

    vault_abs = os.path.join(MEDIA_VAULT_DIR, post_id)
    os.makedirs(vault_abs, exist_ok=True)
    src_abs = resolve_folder(source_folder)

    for fn in needed:
        dst = os.path.join(vault_abs, fn)
        src = os.path.join(src_abs, fn)
        if os.path.isfile(src):
            try:
                if os.path.abspath(src) != os.path.abspath(dst):
                    shutil.copy2(src, dst)
            except Exception:
                pass

    # Remove stale files in this post's vault that are no longer selected
    try:
        for existing_fn in os.listdir(vault_abs):
            if existing_fn not in needed:
                fp = os.path.join(vault_abs, existing_fn)
                if os.path.isfile(fp):
                    os.remove(fp)
    except Exception:
        pass

    return f"data/media_vault/{post_id}"


def delete_post_vault(post_id):
    if not post_id:
        return
    vault_abs = os.path.join(MEDIA_VAULT_DIR, str(post_id))
    if os.path.isdir(vault_abs):
        shutil.rmtree(vault_abs, ignore_errors=True)


def is_uploaded_more_than_24h(post):
    """Returns True if uploaded post is >= 24 hours past its upload timestamp (WIT)."""
    up_str = (post.get("uploaded_at") or "").strip()
    dt = None
    if up_str:
        try:
            clean = up_str.replace(" WIT", "").strip()
            dt = datetime.strptime(clean, "%Y-%m-%d %H:%M:%S").replace(tzinfo=WIT_TZ)
        except Exception:
            dt = None
    if dt is None:
        try:
            dt = datetime.strptime(f"{post.get('date', '')} {post.get('time') or '00:00'}", "%Y-%m-%d %H:%M").replace(tzinfo=WIT_TZ)
        except Exception:
            return False
    return (now_wit() - dt).total_seconds() >= 86400


def cleanup_expired_vault_media(posts=None):
    """
    Deletes duplicated vault media for:
    1. Any post that has been uploaded for >= 24 hours.
    2. Any orphaned vault folder whose post_id no longer exists in posts.json.
    """
    managed_externally = posts is not None
    snap_obj = None
    if not managed_externally:
        posts, snap_obj = split_posts_and_snapshots(read_all_records())

    changed = False
    valid_ids = set()
    for p in posts:
        pid = p.get("id", "")
        if pid:
            valid_ids.add(pid)
        if p.get("status") == "uploaded" and is_uploaded_more_than_24h(p):
            if p.get("vault_dir") or os.path.isdir(os.path.join(MEDIA_VAULT_DIR, pid)):
                delete_post_vault(pid)
                if p.get("vault_dir"):
                    p["vault_dir"] = ""
                    changed = True

    # Clean orphaned folders in data/media_vault/
    if os.path.isdir(MEDIA_VAULT_DIR):
        try:
            for entry in os.listdir(MEDIA_VAULT_DIR):
                full_p = os.path.join(MEDIA_VAULT_DIR, entry)
                if os.path.isdir(full_p) and entry not in valid_ids:
                    shutil.rmtree(full_p, ignore_errors=True)
        except Exception:
            pass

    if not managed_externally and changed:
        save_posts_and_snapshots(posts, snap_obj)
    return changed


def ensure_insights(post, followers_count=0):
    if not isinstance(post.get("insights"), dict):
        post["insights"] = {
            "views": 0,
            "reach": 0,
            "profile_visits": 0,
            "likes": 0,
            "comments": 0,
            "saves": 0,
            "shares": 0,
            "engagement_rate": 0.0
        }
    ins = post["insights"]
    ins["engagement_rate"] = calc_ig_er(
        ins.get("likes", 0),
        ins.get("comments", 0),
        followers_count
    )
    return ins


def fetch_media_insights_session(session, media_id, metrics_csv, access_token):
    result = {}
    try:
        resp = session.get(
            f"{GRAPH_API_BASE}/{media_id}/insights",
            params={"metric": metrics_csv, "access_token": access_token},
            timeout=10
        )
        if resp.status_code == 200:
            for item in resp.json().get("data", []):
                name = item.get("name")
                vals = item.get("values", [])
                if name and vals:
                    val = vals[0].get("value", 0)
                    result[name] = int(val) if isinstance(val, (int, float)) else 0
    except Exception:
        pass
    return result


# ================= PUBLIC MEDIA STAGING & REAL IG PUBLISH =================
def prepare_media_bytes_for_ig(file_path, is_story=False, target_ratio=None):
    """
    Mirrors Live Preview (center-crop object-fit: cover) 100% identically for Instagram upload,
    while maximizing image sharpness & resolution (JPEG quality=95, 4:4:4 subsampling=0, <= 8MB).
    """
    ext = os.path.splitext(file_path)[1].lower()
    base_name = os.path.basename(file_path)
    if ext in VIDEO_EXTENSIONS:
        with open(file_path, "rb") as fp:
            return base_name, fp.read(), "video/mp4", None

    try:
        import io
        from PIL import Image, ImageOps
        with Image.open(file_path) as im:
            im = ImageOps.exif_transpose(im)
            rgb = im.convert("RGB")
            w, h = rgb.size
            if w > 0 and h > 0:
                desired_r = None
                if is_story:
                    desired_r = 9.0 / 16.0
                elif target_ratio == "1:1":
                    desired_r = 1.0
                elif target_ratio == "4:5":
                    desired_r = 4.0 / 5.0
                elif target_ratio == "9:16":
                    # Instagram Graph API Feed/Carousel image minimum aspect ratio is 4:5 (0.8)
                    desired_r = 4.0 / 5.0

                if desired_r:
                    cur_r = w / h
                    if abs(cur_r - desired_r) > 0.005:
                        if cur_r > desired_r:
                            new_w = int(round(h * desired_r))
                            left = max(0, (w - new_w) // 2)
                            rgb = rgb.crop((left, 0, left + new_w, h))
                        else:
                            new_h = int(round(w / desired_r))
                            top = max(0, (h - new_h) // 2)
                            rgb = rgb.crop((0, top, w, top + new_h))

                # Preserve high resolution (up to 2048px) with LANCZOS resampling
                max_dim = 2048
                if max(rgb.size) > max_dim:
                    rgb.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)

            # Encode maximum sharpness baseline JPEG (4:4:4 chroma, quality=95), staying under Meta 8MB limit
            jpg_bytes = b""
            for q in (95, 92, 88):
                buf = io.BytesIO()
                rgb.save(buf, format="JPEG", quality=q, subsampling=0, optimize=True, progressive=False)
                jpg_bytes = buf.getvalue()
                if len(jpg_bytes) <= 7_800_000:
                    break

            jpg_name = re.sub(r"[^a-zA-Z0-9._-]", "_", os.path.splitext(base_name)[0]) + ".jpg"
            return jpg_name, jpg_bytes, "image/jpeg", None
    except ImportError:
        if ext in (".jpg", ".jpeg"):
            with open(file_path, "rb") as fp:
                return base_name, fp.read(), "image/jpeg", None
        return None, None, None, "Library Pillow belum terpasang untuk konversi gambar ke JPEG. Jalankan ulang JALANKAN_APLIKASI.bat."
    except Exception as e:
        return None, None, None, f"Gagal mengonversi gambar ke JPEG: {e}"


def verify_public_media_url(url, is_video=False):
    """Verifies URL using lightweight streamed GET (more reliable than HEAD)."""
    try:
        with requests.get(url, stream=True, allow_redirects=True, timeout=12) as r:
            if r.status_code != 200:
                return False
            ctype = (r.headers.get("Content-Type") or "").lower()
            if is_video:
                return "video/" in ctype or "application/octet-stream" in ctype
            if "image/" in ctype:
                return True
            # Some CDNs return octet-stream for valid JPEG; check JPEG magic bytes (FF D8)
            chunk = next(r.iter_content(chunk_size=4), b"")
            return chunk.startswith(b"\xff\xd8")
    except Exception:
        return False


def stage_via_meta_cdn(upload_name, file_bytes, mime_type, access_token):
    """
    Uploads an unpublished photo to the user's connected Facebook Page so Meta's
    own CDN (fbcdn.net) hosts the JPEG. Immune to ISP/office DNS blocks!
    """
    if not access_token or mime_type.startswith("video/"):
        return None
    try:
        r_pages = requests.get(
            f"{GRAPH_API_BASE}/me/accounts",
            params={"fields": "id,access_token", "access_token": access_token},
            timeout=10
        )
        if r_pages.status_code != 200:
            return None
        pages = r_pages.json().get("data", [])
        if not pages:
            return None
        page_id = pages[0].get("id")
        page_token = pages[0].get("access_token") or access_token
        r_up = requests.post(
            f"{GRAPH_API_BASE}/{page_id}/photos",
            data={"published": "false", "access_token": page_token},
            files={"source": (upload_name, file_bytes, mime_type)},
            timeout=30
        )
        if r_up.status_code == 200 and r_up.json().get("id"):
            photo_id = r_up.json()["id"]
            r_img = requests.get(
                f"{GRAPH_API_BASE}/{photo_id}",
                params={"fields": "images", "access_token": page_token},
                timeout=10
            )
            if r_img.status_code == 200:
                imgs = r_img.json().get("images", [])
                if imgs and imgs[0].get("source"):
                    return imgs[0]["source"]
    except Exception:
        pass
    return None


def stage_local_file_to_public_url(file_path, access_token="", is_story=False, target_ratio=None):
    """
    Stages prepared media to a direct HTTPS URL using ISP-friendly providers:
    1. Meta CDN (unpublished Page photo -> fbcdn.net)
    2. freeimage.host (direct JPEG CDN, not blocked by Indonesian ISP DNS)
    3. 0x0.st (direct file host)
    4. tmpfiles.org (direct /dl/ URL verified via JPEG magic bytes)
    """
    if not os.path.isfile(file_path):
        return None, f"File tidak ditemukan: {file_path}"

    upload_name, file_bytes, mime_type, prep_err = prepare_media_bytes_for_ig(file_path, is_story=is_story, target_ratio=target_ratio)
    if prep_err:
        return None, prep_err

    is_video = mime_type.startswith("video/")
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    }
    errors = []

    # Provider 1: Meta CDN (for images)
    if not is_video and access_token:
        meta_url = stage_via_meta_cdn(upload_name, file_bytes, mime_type, access_token)
        if meta_url:
            return meta_url, None

    # Provider 2: freeimage.host (official public API for images)
    if not is_video:
        try:
            import base64
            b64_img = base64.b64encode(file_bytes).decode("ascii")
            r_fi = requests.post(
                "https://freeimage.host/api/1/upload",
                headers=headers,
                data={
                    "key": "6d207e02198a847aa98d0a2a901485a5",
                    "action": "upload",
                    "source": b64_img,
                    "format": "json"
                },
                timeout=45
            )
            if r_fi.status_code == 200:
                j_fi = r_fi.json()
                u = j_fi.get("image", {}).get("url", "")
                if u.startswith("https://"):
                    return u, None
                errors.append("freeimage: URL kosong")
            else:
                errors.append(f"freeimage HTTP {r_fi.status_code}")
        except Exception as e:
            errors.append(f"freeimage: {e}")

    # Provider 3: 0x0.st (supports images & videos)
    try:
        r_0x = requests.post(
            "https://0x0.st",
            headers=headers,
            files={"file": (upload_name, file_bytes, mime_type)},
            timeout=45
        )
        if r_0x.status_code == 200 and r_0x.text.strip().startswith("https://"):
            u = r_0x.text.strip()
            if verify_public_media_url(u, is_video):
                return u, None
            errors.append("0x0.st invalid content")
        else:
            errors.append(f"0x0.st HTTP {r_0x.status_code}")
    except Exception as e:
        errors.append(f"0x0.st: {e}")

    # Provider 4: tmpfiles.org (/dl/ direct URL)
    try:
        r_tf = requests.post(
            "https://tmpfiles.org/api/v1/upload",
            headers=headers,
            files={"file": (upload_name, file_bytes, mime_type)},
            timeout=45
        )
        if r_tf.status_code == 200:
            raw_url = r_tf.json().get("data", {}).get("url", "")
            if raw_url.startswith("http"):
                u = raw_url.replace("http://", "https://").replace("tmpfiles.org/", "tmpfiles.org/dl/", 1)
                if verify_public_media_url(u, is_video):
                    return u, None
                errors.append("tmpfiles invalid content")
        else:
            errors.append(f"tmpfiles HTTP {r_tf.status_code}")
    except Exception as e:
        errors.append(f"tmpfiles: {e}")

    return None, "Gagal mengunggah media sementara (" + "; ".join(errors) + ")."


def wait_ig_container_ready(container_id, access_token, max_wait=50):
    """Polls IG media container status until FINISHED (strictly checks ERROR/EXPIRED/timeout)."""
    start = time.time()
    last_code = ""
    while time.time() - start < max_wait:
        try:
            r = requests.get(
                f"{GRAPH_API_BASE}/{container_id}",
                params={"fields": "status_code,status", "access_token": access_token},
                timeout=10
            )
            if r.status_code == 200:
                j = r.json()
                code = j.get("status_code", "")
                last_code = code
                if code in ("FINISHED", "PUBLISHED"):
                    return True, None
                if code in ("ERROR", "EXPIRED"):
                    return False, j.get("status") or f"Container media ditolak oleh Instagram ({code})."
        except Exception:
            pass
        time.sleep(2.5)
    if last_code == "IN_PROGRESS":
        return False, "Instagram masih memproses media (timeout). Coba unggah ulang beberapa saat lagi."
    return True, None


def publish_single_story_to_ig(ig_user_id, access_token, fpath):
    """Helper: stages & publishes a single Instagram Story, returns (story_id, permalink, error)."""
    ext = os.path.splitext(fpath)[1].lower()
    is_vid = ext in VIDEO_EXTENSIONS
    pub_url, err = stage_local_file_to_public_url(fpath, access_token, is_story=True)
    if err:
        return None, "", err

    params = {"media_type": "STORIES", "access_token": access_token}
    if is_vid:
        params["video_url"] = pub_url
    else:
        params["image_url"] = pub_url

    r_create = requests.post(f"{GRAPH_API_BASE}/{ig_user_id}/media", data=params, timeout=25)
    if r_create.status_code != 200 or "id" not in r_create.json():
        err_m = r_create.json().get("error", {}).get("message", "Gagal membuat container Story IG.")
        return None, "", f"Instagram Story API: {err_m}"

    creation_id = r_create.json()["id"]
    ok_ready, ready_err = wait_ig_container_ready(creation_id, access_token)
    if not ok_ready:
        return None, "", f"Story: {ready_err}"

    r_pub = requests.post(
        f"{GRAPH_API_BASE}/{ig_user_id}/media_publish",
        data={"creation_id": creation_id, "access_token": access_token},
        timeout=25
    )
    if r_pub.status_code != 200 or "id" not in r_pub.json():
        err_m = r_pub.json().get("error", {}).get("message", "Gagal mempublikasikan Story ke Instagram.")
        return None, "", f"Instagram Story API: {err_m}"

    story_id = str(r_pub.json()["id"])
    permalink = ""
    try:
        r_ver = requests.get(
            f"{GRAPH_API_BASE}/{story_id}",
            params={"fields": "id,permalink", "access_token": access_token},
            timeout=10
        )
        if r_ver.status_code == 200:
            permalink = r_ver.json().get("permalink", "") or ""
    except Exception:
        pass
    return story_id, permalink, None


def publish_post_to_instagram(post, cfg):
    """
    Publishes Feed Single, Carousel, Story, OR Feed+Story to Instagram Graph API.
    - Waits for ALL containers (including Carousel parent!) before media_publish.
    - When also_to_story=True, ALSO publishes the Story to Instagram and stores ig_story_id.
    - Only marks status='uploaded' & synced_live=True when Meta confirms publish ID.
    """
    ig_user_id = (cfg.get("ig_user_id") or cfg.get("api_username") or "").strip()
    access_token = (cfg.get("api_key") or "").strip()
    if not ig_user_id or not access_token or not cfg.get("api_valid"):
        return False, "API Instagram belum aktif atau belum valid. Periksa menu Config terlebih dahulu."

    folder = resolve_post_media_folder(post)
    media_files = post.get("media_files") or []
    if not media_files:
        return False, "File media belum dipilih."

    full_caption = post.get("caption", "").strip()
    hashtags = post.get("hashtags", "").strip()
    if hashtags:
        full_caption = f"{full_caption}\n\n{hashtags}".strip()

    ctype = post.get("content_type", "feed_single")
    is_story_only = (ctype == "story")

    try:
        if is_story_only:
            fpath = os.path.join(folder, media_files[0])
            story_id, permalink, s_err = publish_single_story_to_ig(ig_user_id, access_token, fpath)
            if s_err:
                return False, s_err
            post["ig_media_id"] = story_id
            post["ig_story_id"] = story_id
            post["permalink"] = permalink
            post["status"] = "uploaded"
            post["synced_live"] = True
            post["uploaded_at"] = now_wit_str()
            ensure_insights(post, cfg.get("followers_count", 0))
            return True, "Story IG berhasil terunggah dan terverifikasi tampil di Instagram!"

        # Feed Single or Carousel
        staged_items = []
        for fname in media_files:
            fpath = os.path.join(folder, fname)
            ext = os.path.splitext(fname)[1].lower()
            pub_url, err = stage_local_file_to_public_url(fpath, access_token, is_story=False, target_ratio=post.get("aspect_ratio", "4:5"))
            if err:
                return False, err
            staged_items.append({"url": pub_url, "is_video": ext in VIDEO_EXTENSIONS})

        if ctype == "feed_carousel" and len(staged_items) > 1:
            child_ids = []
            for item in staged_items[:10]:
                params = {"is_carousel_item": "true", "access_token": access_token}
                if item["is_video"]:
                    params["media_type"] = "VIDEO"
                    params["video_url"] = item["url"]
                else:
                    params["image_url"] = item["url"]
                rc = requests.post(f"{GRAPH_API_BASE}/{ig_user_id}/media", data=params, timeout=25)
                if rc.status_code != 200 or "id" not in rc.json():
                    err_m = rc.json().get("error", {}).get("message", "Gagal membuat slide carousel.")
                    return False, f"Instagram API: {err_m}"
                cid = rc.json()["id"]
                ok_c, err_c = wait_ig_container_ready(cid, access_token)
                if not ok_c:
                    return False, err_c
                child_ids.append(cid)

            r_parent = requests.post(
                f"{GRAPH_API_BASE}/{ig_user_id}/media",
                data={
                    "media_type": "CAROUSEL",
                    "children": ",".join(child_ids),
                    "caption": full_caption,
                    "access_token": access_token,
                    **({"location_id": post.get("location_id")} if post.get("location_id") else {})
                },
                timeout=25
            )
            if r_parent.status_code != 200 or "id" not in r_parent.json():
                err_m = r_parent.json().get("error", {}).get("message", "Gagal membuat container carousel.")
                return False, f"Instagram API: {err_m}"
            creation_id = r_parent.json()["id"]
            # CRITICAL FIX: Wait for Carousel parent container to be FINISHED before publish!
            ok_p, err_p = wait_ig_container_ready(creation_id, access_token)
            if not ok_p:
                return False, err_p
        else:
            item = staged_items[0]
            params = {"caption": full_caption, "access_token": access_token}
            if post.get("location_id"):
                params["location_id"] = post["location_id"]
            if item["is_video"]:
                params["media_type"] = "REELS"
                params["video_url"] = item["url"]
            else:
                params["image_url"] = item["url"]

            r_create = requests.post(f"{GRAPH_API_BASE}/{ig_user_id}/media", data=params, timeout=25)
            if r_create.status_code != 200 or "id" not in r_create.json():
                err_m = r_create.json().get("error", {}).get("message", "Gagal membuat container media.")
                return False, f"Instagram API: {err_m}"
            creation_id = r_create.json()["id"]
            ok_ready, ready_err = wait_ig_container_ready(creation_id, access_token)
            if not ok_ready:
                return False, ready_err

        # Publish Feed/Carousel container
        r_pub = requests.post(
            f"{GRAPH_API_BASE}/{ig_user_id}/media_publish",
            data={"creation_id": creation_id, "access_token": access_token},
            timeout=25
        )
        if r_pub.status_code != 200 or "id" not in r_pub.json():
            err_m = r_pub.json().get("error", {}).get("message", "Gagal mempublikasikan media ke Instagram.")
            return False, f"Instagram API: {err_m}"

        published_id = str(r_pub.json()["id"])

        permalink = ""
        media_url = ""
        r_ver = requests.get(
            f"{GRAPH_API_BASE}/{published_id}",
            params={"fields": "id,permalink,media_url,thumbnail_url,timestamp", "access_token": access_token},
            timeout=10
        )
        if r_ver.status_code == 200:
            vj = r_ver.json()
            permalink = vj.get("permalink", "") or ""
            media_url = vj.get("thumbnail_url") or vj.get("media_url") or ""

        post["ig_media_id"] = published_id
        post["permalink"] = permalink
        post["media_url"] = media_url
        post["status"] = "uploaded"
        post["synced_live"] = True
        post["uploaded_at"] = now_wit_str()
        ensure_insights(post, cfg.get("followers_count", 0))

        # CRITICAL FIX: If also_to_story is enabled, ACTUALLY publish the Story to Instagram!
        if post.get("also_to_story"):
            story_files = post.get("story_media_files") or []
            story_fname = story_files[0] if story_files else media_files[0]
            story_fpath = os.path.join(folder, story_fname)
            sid, s_perm, s_err = publish_single_story_to_ig(ig_user_id, access_token, story_fpath)
            if sid:
                post["ig_story_id"] = sid
                post["story_permalink"] = s_perm
                post["story_uploaded"] = True
                return True, "Feed & Story berhasil terunggah dan terverifikasi tampil di Instagram!"
            else:
                post["story_uploaded"] = False
                post["story_error"] = s_err
                return True, f"Feed berhasil terunggah, namun Story gagal: {s_err}"

        return True, "Berhasil terunggah dan terverifikasi tampil di Instagram!"
    except Exception as e:
        return False, f"Error saat publikasi Instagram: {e}"


def execute_live_publish(post, cfg):
    pid = post.get("id", "")
    with PUBLISH_LOCK:
        if pid in PUBLISHING_IDS:
            return False, "Konten ini sedang dalam proses unggah. Mohon tunggu."
        PUBLISHING_IDS.add(pid)
    try:
        return publish_post_to_instagram(post, cfg)
    finally:
        with PUBLISH_LOCK:
            PUBLISHING_IDS.discard(pid)


# ================= BACKGROUND AUTO-PUBLISH SCHEDULER (WIT) =================
def auto_publish_scheduler_loop():
    global SCHEDULER_STARTED_AT, SCHEDULER_LAST_TICK
    SCHEDULER_STARTED_AT = now_wit_str()
    SCHEDULER_LAST_TICK = SCHEDULER_STARTED_AT
    while True:
        try:
            time.sleep(30)
            SCHEDULER_LAST_TICK = now_wit_str()
            cfg = get_config_data()
            posts, snap_obj = split_posts_and_snapshots(read_all_records())
            changed = False
            for idx, p in enumerate(posts):
                if p.get("status") == "scheduled" and p.get("date") and p.get("time"):
                    if is_schedule_passed_wit(p["date"], p["time"]):
                        has_title = bool((p.get("commemorating_day") or "").strip())
                        has_media = bool(p.get("media_files"))
                        if has_title and has_media:
                            ok, msg = execute_live_publish(p, cfg)
                            if ok:
                                p["last_tg_error_notified"] = ""
                                posts[idx] = p
                                changed = True
                                notify_telegram_publish_status(p, cfg, True, msg)
                            else:
                                p["last_error"] = msg
                                if p.get("last_tg_error_notified") != msg:
                                    if notify_telegram_publish_status(p, cfg, False, msg):
                                        p["last_tg_error_notified"] = msg
                                posts[idx] = p
                                changed = True
            if cleanup_expired_vault_media(posts):
                changed = True
            if changed:
                save_posts_and_snapshots(posts, snap_obj)
            check_and_send_telegram_reminders(cfg, posts)
            check_and_send_token_expiry_reminder(cfg)
        except Exception:
            pass


@app.route("/api/health", methods=["GET"])
def api_health():
    deep = request.args.get("deep", "0") == "1"
    cfg = get_config_data()
    scheduler_ok = bool(SCHEDULER_STARTED_AT)
    storage_ok = os.path.isdir(DATA_DIR) and os.access(DATA_DIR, os.W_OK)

    ig_user_id = (cfg.get("ig_user_id") or cfg.get("api_username") or "").strip()
    access_token = (cfg.get("api_key") or "").strip()
    ig_ok = bool(cfg.get("api_valid") and ig_user_id and access_token)

    if deep and ig_user_id and access_token:
        try:
            r = requests.get(
                f"{GRAPH_API_BASE}/{ig_user_id}",
                params={"fields": "id", "access_token": access_token},
                timeout=5
            )
            ig_ok = (r.status_code == 200 and "id" in r.json())
        except Exception:
            ig_ok = False

    auto_post_ready = bool(scheduler_ok and storage_ok and ig_ok)
    return jsonify({
        "ok": True,
        "auto_post_ready": auto_post_ready,
        "checks": {
            "server": True,
            "scheduler": scheduler_ok,
            "storage": storage_ok,
            "instagram_api": ig_ok
        },
        "time_wit": now_wit_str()
    })


LOGO_IMAGE_EXTENSIONS = (".png", ".svg", ".webp", ".jpg", ".jpeg", ".ico", ".gif", ".bmp")


def find_custom_brand_logo():
    """Finds any image named 'smi-logo.*' inside templates/ folder."""
    tpl_dir = os.path.join(BASE_DIR, "templates")
    if not os.path.isdir(tpl_dir):
        return None
    try:
        for entry in sorted(os.listdir(tpl_dir)):
            stem, ext = os.path.splitext(entry)
            if stem.lower() == "smi-logo" and ext.lower() in LOGO_IMAGE_EXTENSIONS:
                full_p = os.path.join(tpl_dir, entry)
                if os.path.isfile(full_p):
                    return full_p
    except Exception:
        pass
    return None


@app.route("/api/brand-logo", methods=["GET"])
def api_brand_logo():
    logo_path = find_custom_brand_logo()
    if not logo_path:
        abort(404)
    mime, _ = mimetypes.guess_type(logo_path)
    if logo_path.lower().endswith(".svg"):
        mime = "image/svg+xml"
    return send_file(logo_path, mimetype=mime or "image/png")


@app.route("/favicon.ico")
def favicon():
    custom_logo = find_custom_brand_logo()
    if custom_logo:
        mime, _ = mimetypes.guess_type(custom_logo)
        if custom_logo.lower().endswith(".svg"):
            mime = "image/svg+xml"
        return send_file(custom_logo, mimetype=mime or "image/png")
    ico = os.path.join(BASE_DIR, "static", "favicon.ico")
    if os.path.isfile(ico):
        return send_file(ico, mimetype="image/vnd.microsoft.icon")
    abort(404)


@app.route("/")
def index():
    return render_template("index.html", has_custom_logo=bool(find_custom_brand_logo()))


# ================= CONFIG API =================
@app.route("/api/config", methods=["GET"])
def api_get_config():
    cfg = get_config_data()
    return jsonify({"ok": True, "config": cfg, "sample_media_dir": SAMPLE_MEDIA_DIR})


@app.route("/api/config", methods=["POST"])
def api_save_config():
    payload = request.get_json(silent=True) or {}
    cfg = get_config_data()
    if "api_username" in payload:
        api_username = str(payload.get("api_username", "")).strip()
        cfg["api_username"] = api_username
        cfg["ig_user_id"] = str(payload.get("ig_user_id", "")).strip() or api_username
    if "api_key" in payload:
        cfg["api_key"] = str(payload.get("api_key", "")).strip()
    if "ig_display_handle" in payload:
        cfg["ig_display_handle"] = str(payload.get("ig_display_handle", "stageof.saumlaki")).strip() or "stageof.saumlaki"
    if "default_folder" in payload:
        cfg["default_folder"] = str(payload.get("default_folder", "")).strip() or SAMPLE_MEDIA_DIR
    if "telegram_enabled" in payload:
        cfg["telegram_enabled"] = bool(payload.get("telegram_enabled", False))
    if "telegram_notify_publish" in payload:
        cfg["telegram_notify_publish"] = bool(payload.get("telegram_notify_publish", True))
    if "telegram_notify_token" in payload:
        cfg["telegram_notify_token"] = bool(payload.get("telegram_notify_token", True))
    if "telegram_bot_token" in payload:
        cfg["telegram_bot_token"] = str(payload.get("telegram_bot_token", "")).strip()
    if "telegram_chat_id" in payload:
        cfg["telegram_chat_id"] = str(payload.get("telegram_chat_id", "")).strip()
    if "telegram_template" in payload:
        tpl = str(payload.get("telegram_template", "")).strip()
        cfg["telegram_template"] = tpl or "REMINDER\nBesok adalah {penanda} ({tanggal}), material postingan belum dibuat/terjadwal. Harap bisa ditindaklanjuti."
    if "token_expires_at" in payload:
        cfg["token_expires_at"] = str(payload.get("token_expires_at", "")).strip()
    if "ui_style" in payload:
        st = str(payload.get("ui_style", "default")).strip()
        cfg["ui_style"] = st if st in ("default", "liquid_glass") else "default"
    if "liquid_glass_opacity" in payload:
        try:
            op = int(payload.get("liquid_glass_opacity", 35))
            cfg["liquid_glass_opacity"] = max(1, min(90, op))
        except Exception:
            cfg["liquid_glass_opacity"] = 35
    if "color_palette" in payload:
        cp = str(payload.get("color_palette", "default")).strip().lower()
        allowed_palettes = {
            "default", "deep_navy", "royal_blue", "sky_blue", "natural_green",
            "lime_green", "sunshine_yellow", "orange_blossom", "piercing_red",
            "earth_brown", "monochrome"
        }
        cfg["color_palette"] = cp if cp in allowed_palettes else "default"
    with DATA_LOCK:
        write_json(CONFIG_FILE, cfg)
    return jsonify({"ok": True, "config": cfg})


@app.route("/api/config/reset", methods=["POST"])
def api_reset_config():
    default_cfg = {
        "api_username": "",
        "ig_user_id": "",
        "api_key": "",
        "ig_display_handle": "stageof.saumlaki",
        "followers_count": 0,
        "default_folder": SAMPLE_MEDIA_DIR,
        "api_valid": None,
        "last_checked": "",
        "last_synced": "",
        "daily_profile_views": {},
        "telegram_enabled": False,
        "telegram_notify_publish": True,
        "telegram_notify_token": True,
        "telegram_bot_token": "",
        "telegram_chat_id": "",
        "telegram_template": "REMINDER\nBesok adalah {penanda} ({tanggal}), material postingan belum dibuat/terjadwal. Harap bisa ditindaklanjuti.",
        "telegram_sent_log": {},
        "token_expires_at": "",
        "ui_style": "default",
        "liquid_glass_opacity": 35,
        "color_palette": "default"
    }
    with DATA_LOCK:
        write_json(CONFIG_FILE, default_cfg)
    return jsonify({"ok": True, "config": default_cfg, "message": "Konfigurasi berhasil direset."})


@app.route("/api/check-api", methods=["POST"])
def api_check_api():
    payload = request.get_json(silent=True) or {}
    api_username = str(payload.get("api_username", "")).strip()
    api_key = str(payload.get("api_key", "")).strip()
    now_str = now_wit_str()
    valid = False
    detail = "periksa kunci API kembali"
    detected_ig_id = api_username
    followers_count = 0

    if api_username and api_key:
        try:
            resp = requests.get(
                f"{GRAPH_API_BASE}/{api_username}",
                params={"fields": "id,username,followers_count", "access_token": api_key},
                timeout=8
            )
            if resp.status_code == 200 and "id" in resp.json():
                j = resp.json()
                valid = True
                detected_ig_id = str(j.get("id", api_username))
                followers_count = int(j.get("followers_count", 0) or 0)
                detail = f"Kunci API Meta valid ({j.get('username', api_username)})"
        except Exception:
            valid = False

    cfg = get_config_data()
    cfg["api_username"] = api_username
    cfg["ig_user_id"] = detected_ig_id
    cfg["api_key"] = api_key
    cfg["api_valid"] = valid
    cfg["last_checked"] = now_str
    if followers_count > 0:
        cfg["followers_count"] = followers_count
    if valid:
        detected_exp = detect_ig_token_expiry(api_key)
        if detected_exp:
            cfg["token_expires_at"] = detected_exp
        elif not cfg.get("token_expires_at"):
            cfg["token_expires_at"] = (now_wit().date() + timedelta(days=60)).strftime("%Y-%m-%d")
    write_json(CONFIG_FILE, cfg)

    return jsonify({
        "ok": True,
        "valid": valid,
        "message": detail,
        "ig_user_id": detected_ig_id,
        "followers_count": cfg.get("followers_count", 0),
        "token_expires_at": cfg.get("token_expires_at", ""),
        "last_checked": now_str
    })




# ================= HASHTAG QUICK ACCESS & POST ANALYSIS =================
HASHTAG_PREFS_FILE = os.path.join(DATA_DIR, "hashtag_prefs.json")

DOMAIN_KEYWORD_TAGS = [
    (("gempa", "magnitudo", "shakemap", "guncangan", "sesar", "tektonik", "tsunami", "pusat gempa"), ["#InfoGempa", "#GempaBumi", "#BMKG", "#MitigasiBencana"]),
    (("cuaca", "hujan", "awan", "angin", "suhu", "kelembapan", "petir", "cerah"), ["#InfoCuaca", "#PrakiraanCuaca", "#BMKG", "#CuacaIndonesia"]),
    (("maritim", "gelombang", "laut", "pelabuhan", "kapal", "nelayan", "pasang", "surut"), ["#CuacaMaritim", "#InfoMaritim", "#GelombangLaut", "#BMKG"]),
    (("iklim", "kemarau", "musim", "curah hujan", "el nino", "la nina", "kekeringan"), ["#InfoIklim", "#IklimBMKG", "#PerubahanIklim"]),
    (("saumlaki", "tanimbar", "maluku", "kkt"), ["#StageofSaumlaki", "#Saumlaki", "#KepulauanTanimbar", "#Maluku"]),
    (("edukasi", "literasi", "skala", "mmi", "sosialisasi", "simulasi", "panduan"), ["#EdukasiBMKG", "#LiterasiKebencanaan", "#BMKG"])
]


def load_hashtag_prefs():
    default_prefs = {"dismissed": [], "pinned": []}
    raw = read_json(HASHTAG_PREFS_FILE, default_prefs)
    if not isinstance(raw, dict):
        return default_prefs
    dismissed = [normalize_hashtag(t) for t in (raw.get("dismissed") or []) if normalize_hashtag(t)]
    pinned = [normalize_hashtag(t) for t in (raw.get("pinned") or []) if normalize_hashtag(t)]
    return {"dismissed": sorted(set(dismissed)), "pinned": sorted(set(pinned))}


def save_hashtag_prefs(prefs):
    write_json(HASHTAG_PREFS_FILE, {
        "dismissed": sorted(set(prefs.get("dismissed") or [])),
        "pinned": sorted(set(prefs.get("pinned") or []))
    })


def normalize_hashtag(raw):
    s = str(raw or "").strip()
    if not s:
        return ""
    s = re.sub(r"[^\w\u00C0-\u024F#]+", "", s)
    if not s:
        return ""
    if not s.startswith("#"):
        s = "#" + s
    if len(s) < 2:
        return ""
    return s


def extract_hashtags_from_text(text):
    if not text:
        return []
    found = re.findall(r"#[\w\u00C0-\u024F]+", str(text))
    out = []
    for t in found:
        nt = normalize_hashtag(t)
        if nt:
            out.append(nt)
    return out


def analyze_post_content_for_hashtags(caption, title, location, existing_tags, dismissed_set):
    combined = " ".join([str(title or ""), str(caption or ""), str(location or "")]).lower()
    existing_low = {t.lower() for t in existing_tags}
    scores = {}

    for keywords, tags in DOMAIN_KEYWORD_TAGS:
        hits = sum(1 for kw in keywords if kw in combined)
        if hits > 0:
            for tag in tags:
                low = tag.lower()
                if low in dismissed_set or low in existing_low:
                    continue
                scores[low] = {"tag": tag, "score": scores.get(low, {}).get("score", 0) + hits * 2}

    # Also extract capitalized topic tokens from caption/title as contextual tags
    tokens = re.findall(r"\b[A-Za-z]{4,18}\b", f"{title or ''} {caption or ''}")
    stop_words = {
        "yang", "dari", "untuk", "dengan", "pada", "oleh", "akan", "telah", "dapat",
        "informasi", "stasiun", "geofisika", "saumlaki", "bmkg", "tanggal", "pukul",
        "lokasi", "kedalaman", "wilayah", "masyarakat", "harap", "tenang", "waspada"
    }
    tok_counts = {}
    for tok in tokens:
        low = tok.lower()
        if low in stop_words:
            continue
        tok_counts[low] = tok_counts.get(low, 0) + 1

    for low, cnt in sorted(tok_counts.items(), key=lambda kv: kv[1], reverse=True)[:4]:
        if cnt >= 1:
            tag = "#" + low.capitalize()
            if tag.lower() not in dismissed_set and tag.lower() not in existing_low and tag.lower() not in scores:
                scores[tag.lower()] = {"tag": tag, "score": cnt}

    ranked = sorted(scores.values(), key=lambda x: x["score"], reverse=True)
    return [x["tag"] for x in ranked[:6]]


@app.route("/api/hashtags/recommendations", methods=["POST"])
def api_hashtag_recommendations():
    payload = request.get_json(silent=True) or {}
    caption = str(payload.get("caption", ""))
    title = str(payload.get("title", ""))
    location = str(payload.get("location", ""))
    current_hashtags_raw = str(payload.get("hashtags", ""))
    current_tags = set(t.lower() for t in extract_hashtags_from_text(current_hashtags_raw))

    prefs = load_hashtag_prefs()
    dismissed_set = set(t.lower() for t in prefs["dismissed"])

    posts, _ = split_posts_and_snapshots(read_all_records())
    freq_map = {}

    for p in posts:
        tags_in_post = []
        tags_in_post.extend(extract_hashtags_from_text(p.get("hashtags", "")))
        tags_in_post.extend(extract_hashtags_from_text(p.get("caption", "")))
        for t in set(tags_in_post):
            low = t.lower()
            if low in dismissed_set:
                continue
            if low not in freq_map:
                freq_map[low] = {"tag": t, "count": 0}
            freq_map[low]["count"] += 1

    # Quick Access: hashtags used >= 2 times (or pinned by user), excluding already-applied ones
    quick_access = []
    for low, item in sorted(freq_map.items(), key=lambda kv: (-kv[1]["count"], kv[1]["tag"].lower())):
        if item["count"] >= 2 or low in {x.lower() for x in prefs["pinned"]}:
            quick_access.append({
                "tag": item["tag"],
                "count": item["count"],
                "applied": low in current_tags
            })

    # Post-based AI/keyword recommendations
    analysis_tags = analyze_post_content_for_hashtags(
        caption=caption,
        title=title,
        location=location,
        existing_tags=list(current_tags),
        dismissed_set=dismissed_set
    )

    # Also boost historical tags whose words match current post text
    text_tokens = set(re.findall(r"[a-z]{4,}", f"{title} {caption} {location}".lower()))
    context_boosted = []
    if text_tokens:
        for low, item in freq_map.items():
            if low in current_tags:
                continue
            tag_word = low.lstrip("#")
            if any(tok in tag_word or tag_word in tok for tok in text_tokens):
                context_boosted.append(item["tag"])

    combined_analysis = []
    for t in context_boosted + analysis_tags:
        if t.lower() not in {x.lower() for x in combined_analysis} and t.lower() not in dismissed_set:
            combined_analysis.append(t)

    return jsonify({
        "ok": True,
        "quick_access": quick_access[:12],
        "post_suggestions": combined_analysis[:6],
        "dismissed_count": len(prefs["dismissed"])
    })


@app.route("/api/hashtags/dismiss", methods=["POST"])
def api_hashtag_dismiss():
    payload = request.get_json(silent=True) or {}
    tag = normalize_hashtag(payload.get("tag", ""))
    if not tag:
        return jsonify({"ok": False, "error": "Hashtag tidak valid."}), 400
    prefs = load_hashtag_prefs()
    low = tag.lower()
    prefs["dismissed"] = [t for t in prefs["dismissed"] if t.lower() != low] + [tag]
    prefs["pinned"] = [t for t in prefs["pinned"] if t.lower() != low]
    save_hashtag_prefs(prefs)
    return jsonify({"ok": True, "dismissed_tag": tag, "dismissed": prefs["dismissed"]})


@app.route("/api/hashtags/restore", methods=["POST"])
def api_hashtag_restore():
    save_hashtag_prefs({"dismissed": [], "pinned": []})
    return jsonify({"ok": True, "message": "Daftar hashtag yang dihapus telah dipulihkan."})




# ================= CALENDAR MARKERS (PENANDA TANGGAL) =================
MARKERS_FILE = os.path.join(DATA_DIR, "calendar_markers.json")


def load_calendar_markers():
    raw = read_json(MARKERS_FILE, {})
    return raw if isinstance(raw, dict) else {}


def save_calendar_markers(markers):
    write_json(MARKERS_FILE, markers if isinstance(markers, dict) else {})


@app.route("/api/markers", methods=["GET"])
def api_get_markers():
    return jsonify({"ok": True, "markers": load_calendar_markers()})


@app.route("/api/markers", methods=["POST"])
def api_save_marker():
    payload = request.get_json(silent=True) or {}
    date_str = str(payload.get("date", "")).strip()
    text = str(payload.get("text", "")).strip()
    if not date_str:
        return jsonify({"ok": False, "error": "Tanggal tidak valid."}), 400
    if not text:
        return jsonify({"ok": False, "error": "Teks penanda tidak boleh kosong."}), 400
    markers = load_calendar_markers()
    markers[date_str] = text[:80]
    save_calendar_markers(markers)
    return jsonify({"ok": True, "date": date_str, "text": markers[date_str], "markers": markers})


@app.route("/api/markers/<date_str>", methods=["DELETE"])
def api_delete_marker(date_str):
    markers = load_calendar_markers()
    markers.pop(date_str, None)
    save_calendar_markers(markers)
    return jsonify({"ok": True, "deleted_date": date_str, "markers": markers})




# ================= INSTAGRAM LOCATION PRESETS (OPSI B: META LOCATION ID) =================
LOCATION_PRESETS_FILE = os.path.join(DATA_DIR, "location_presets.json")
DEFAULT_LOCATION_PRESETS = [
    {"id": "", "name": "Saumlaki, Kepulauan Tanimbar", "city": "Saumlaki, Maluku"},
    {"id": "", "name": "Stasiun Geofisika Saumlaki", "city": "Olilit, Kepulauan Tanimbar"},
    {"id": "", "name": "Kabupaten Kepulauan Tanimbar", "city": "Maluku, Indonesia"},
    {"id": "", "name": "Ambon, Maluku", "city": "Maluku, Indonesia"},
    {"id": "", "name": "BMKG Pusat", "city": "Jakarta, Indonesia"}
]


def load_location_presets():
    raw = read_json(LOCATION_PRESETS_FILE, DEFAULT_LOCATION_PRESETS)
    if not isinstance(raw, list) or not raw:
        return list(DEFAULT_LOCATION_PRESETS)
    return raw


def save_location_presets(presets):
    write_json(LOCATION_PRESETS_FILE, presets if isinstance(presets, list) else [])


@app.route("/api/locations/presets", methods=["GET"])
def api_get_location_presets():
    return jsonify({"ok": True, "presets": load_location_presets()})


@app.route("/api/locations/presets", methods=["POST"])
def api_add_location_preset():
    payload = request.get_json(silent=True) or {}
    name = str(payload.get("name", "")).strip()
    loc_id = str(payload.get("id", "")).strip()
    city = str(payload.get("city", "")).strip()
    if not name:
        return jsonify({"ok": False, "error": "Nama lokasi wajib diisi."}), 400
    presets = load_location_presets()
    # Update if same name exists, else prepend
    updated = False
    for p in presets:
        if p.get("name", "").lower() == name.lower():
            p["id"] = loc_id
            if city:
                p["city"] = city
            updated = True
            break
    if not updated:
        presets.insert(0, {"id": loc_id, "name": name, "city": city or "Preset IG"})
    save_location_presets(presets)
    return jsonify({"ok": True, "presets": presets})


@app.route("/api/locations/presets/<int:idx>", methods=["DELETE"])
def api_delete_location_preset(idx):
    presets = load_location_presets()
    if 0 <= idx < len(presets):
        presets.pop(idx)
        save_location_presets(presets)
    return jsonify({"ok": True, "presets": presets})


@app.route("/api/locations/search", methods=["GET"])
def api_search_locations():
    q = (request.args.get("q") or "").strip()
    presets = load_location_presets()
    if not q:
        return jsonify({"ok": True, "source": "preset", "results": presets})

    ql = q.lower()
    matched = [
        p for p in presets
        if ql in str(p.get("name", "")).lower()
        or ql in str(p.get("city", "")).lower()
        or (p.get("id") and ql in str(p.get("id")))
    ]
    return jsonify({"ok": True, "source": "preset", "results": matched})




# ================= TELEGRAM REMINDER (H-1 PENANDA KALENDER) =================
def send_telegram_message(bot_token, chat_id, text):
    bot_token = (bot_token or "").strip()
    chat_id = (chat_id or "").strip()
    if not bot_token or not chat_id:
        return False, "Bot Token dan Chat ID Telegram wajib diisi."
    try:
        resp = requests.post(
            f"https://api.telegram.org/bot{bot_token}/sendMessage",
            json={"chat_id": chat_id, "text": text},
            timeout=12
        )
        j = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}
        if resp.status_code == 200 and j.get("ok"):
            return True, "Pesan Telegram berhasil dikirim!"
        err_desc = j.get("description") or f"HTTP {resp.status_code}"
        return False, f"Telegram API: {err_desc}"
    except Exception as e:
        return False, f"Gagal mengirim ke Telegram: {e}"


def check_and_send_telegram_reminders(cfg, posts):
    """
    Sends H-1 Telegram reminders at 10:00 WIT and 19:00 WIT for any tomorrow date
    that has a calendar marker in calendar_markers.json AND has no scheduled/uploaded post yet.
    """
    if not cfg.get("telegram_enabled"):
        return
    token = (cfg.get("telegram_bot_token") or "").strip()
    chat_id = (cfg.get("telegram_chat_id") or "").strip()
    if not token or not chat_id:
        return

    now = now_wit()
    slot = None
    if 10 <= now.hour < 19:
        slot = "10"
    elif now.hour >= 19:
        slot = "19"
    if not slot:
        return

    tomorrow_iso = (now + timedelta(days=1)).strftime("%Y-%m-%d")
    markers = load_calendar_markers()
    marker_text = (markers.get(tomorrow_iso) or "").strip()
    if not marker_text:
        return

    # If at least 1 post is already scheduled or uploaded for tomorrow, no reminder needed
    has_post_for_tomorrow = any(
        (p.get("date") == tomorrow_iso and p.get("status") in ("scheduled", "uploaded"))
        for p in posts
    )
    if has_post_for_tomorrow:
        return

    sent_log = cfg.get("telegram_sent_log") or {}
    log_key = f"{tomorrow_iso}_{slot}"
    if sent_log.get(log_key):
        return

    tpl = (cfg.get("telegram_template") or "").strip() or (
        "REMINDER\nBesok adalah {penanda} ({tanggal}), material postingan belum dibuat/terjadwal. Harap bisa ditindaklanjuti."
    )
    msg = tpl.replace("{penanda}", marker_text).replace("{tanggal}", tomorrow_iso)
    ok, _ = send_telegram_message(token, chat_id, msg)
    if ok:
        sent_log[log_key] = now_wit_str()
        # Keep only recent 60 log entries
        if len(sent_log) > 60:
            for k in sorted(sent_log.keys())[:-60]:
                sent_log.pop(k, None)
        cfg["telegram_sent_log"] = sent_log
        write_json(CONFIG_FILE, cfg)




def detect_ig_token_expiry(access_token):
    """Attempts to read Meta token expiry via /debug_token. Returns YYYY-MM-DD, 'never', or ''."""
    token = (access_token or "").strip()
    if not token:
        return ""
    try:
        r = requests.get(
            f"{GRAPH_API_BASE}/debug_token",
            params={"input_token": token, "access_token": token},
            timeout=6
        )
        if r.status_code == 200:
            data = (r.json() or {}).get("data") or {}
            exp = data.get("expires_at")
            if exp == 0:
                return "never"
            if isinstance(exp, (int, float)) and exp > 0:
                return datetime.fromtimestamp(int(exp), tz=timezone.utc).astimezone(WIT_TZ).strftime("%Y-%m-%d")
            dexp = data.get("data_access_expires_at")
            if isinstance(dexp, (int, float)) and dexp > 0:
                return datetime.fromtimestamp(int(dexp), tz=timezone.utc).astimezone(WIT_TZ).strftime("%Y-%m-%d")
    except Exception:
        pass
    return ""


def notify_telegram_publish_status(post, cfg, success, detail_msg=""):
    """Sends Telegram notification for Instagram publish success or failure."""
    if not cfg.get("telegram_enabled") or not cfg.get("telegram_notify_publish", True):
        return False
    token = (cfg.get("telegram_bot_token") or "").strip()
    chat_id = (cfg.get("telegram_chat_id") or "").strip()
    if not token or not chat_id:
        return False

    title = (post.get("commemorating_day") or "Tanpa Judul").strip()
    ctype = post.get("content_type", "feed_single")
    type_label = "Story IG" if ctype == "story" else ("Carousel" if ctype == "feed_carousel" else "Feed")
    if post.get("also_to_story") and ctype != "story":
        type_label += " + Story"
    sched_str = f"{post.get('date', '')} {post.get('time', '')} WIT".strip()

    if success:
        lines = [
            "[SUKSES] AUTO-PUBLISH INSTAGRAM",
            f"Judul: {title}",
            f"Tipe: {type_label}",
            f"Waktu: {post.get('uploaded_at') or now_wit_str()}"
        ]
        if post.get("permalink"):
            lines.append(f"Link: {post['permalink']}")
        if detail_msg and "namun Story gagal" in detail_msg:
            lines.append(f"Catatan: {detail_msg}")
    else:
        lines = [
            "[GAGAL] AUTO-PUBLISH INSTAGRAM",
            f"Judul: {title}",
            f"Tipe: {type_label}",
            f"Jadwal: {sched_str}",
            f"Keterangan: {detail_msg or 'Gagal mengunggah ke Instagram.'}"
        ]

    ok, _ = send_telegram_message(token, chat_id, "\n".join(lines))
    return ok


def check_and_send_token_expiry_reminder(cfg):
    """Sends Telegram warning at H-7, H-3, H-1, H-0, or Expired (once per day after 09:00 WIT)."""
    if not cfg.get("telegram_enabled") or not cfg.get("telegram_notify_token", True):
        return
    token = (cfg.get("telegram_bot_token") or "").strip()
    chat_id = (cfg.get("telegram_chat_id") or "").strip()
    if not token or not chat_id:
        return

    exp_str = (cfg.get("token_expires_at") or "").strip()
    if not exp_str or exp_str.lower() == "never":
        return

    now = now_wit()
    if now.hour < 9:
        return

    try:
        exp_date = datetime.strptime(exp_str, "%Y-%m-%d").date()
    except Exception:
        return

    days_left = (exp_date - now.date()).days
    if days_left not in (7, 3, 1, 0) and days_left > 0:
        return

    today_iso = now.strftime("%Y-%m-%d")
    sent_log = cfg.get("telegram_sent_log") or {}
    log_key = f"token_exp_{today_iso}"
    if sent_log.get(log_key):
        return

    if days_left < 0:
        status_line = f"Access Token Instagram SUDAH KEDALUWARSA sejak {exp_str} ({abs(days_left)} hari lalu)."
    elif days_left == 0:
        status_line = f"Access Token Instagram akan KEDALUWARSA HARI INI ({exp_str})."
    else:
        status_line = f"Access Token Instagram akan kedaluwarsa dalam {days_left} hari (tanggal {exp_str})."

    msg = (
        "PERINGATAN TOKEN INSTAGRAM\n"
        f"{status_line}\n"
        "Harap segera perbarui Access Token di menu Config agar jadwal unggah & sinkronisasi tidak terhenti."
    )
    ok, _ = send_telegram_message(token, chat_id, msg)
    if ok:
        sent_log[log_key] = now_wit_str()
        if len(sent_log) > 60:
            for k in sorted(sent_log.keys())[:-60]:
                sent_log.pop(k, None)
        cfg["telegram_sent_log"] = sent_log
        write_json(CONFIG_FILE, cfg)


@app.route("/api/telegram/test", methods=["POST"])
def api_telegram_test():
    payload = request.get_json(silent=True) or {}
    cfg = get_config_data()
    token = str(payload.get("telegram_bot_token") or cfg.get("telegram_bot_token") or "").strip()
    chat_id = str(payload.get("telegram_chat_id") or cfg.get("telegram_chat_id") or "").strip()
    tpl = str(payload.get("telegram_template") or cfg.get("telegram_template") or "").strip()
    if not tpl:
        tpl = "REMINDER\nBesok adalah {penanda} ({tanggal}), material postingan belum dibuat/terjadwal. Harap bisa ditindaklanjuti."
    sample_date = (now_wit() + timedelta(days=1)).strftime("%Y-%m-%d")
    preview_msg = tpl.replace("{penanda}", "Contoh Penanda (Test)").replace("{tanggal}", sample_date)
    ok, msg = send_telegram_message(token, chat_id, preview_msg)
    return jsonify({"ok": ok, "message": msg}), (200 if ok else 400)


# ================= NATIVE FOLDER PICKER & SCANNER =================
@app.route("/api/browse-folder", methods=["POST"])
def api_browse_folder():
    payload = request.get_json(silent=True) or {}
    initial_dir = resolve_folder(payload.get("initial_dir", ""))
    if not os.path.isdir(initial_dir):
        initial_dir = SAMPLE_MEDIA_DIR
    script = (
        "import tkinter as tk\n"
        "from tkinter import filedialog\n"
        "root = tk.Tk()\n"
        "root.withdraw()\n"
        "root.attributes('-topmost', True)\n"
        f"folder = filedialog.askdirectory(initialdir={initial_dir!r}, title='Pilih Folder Media')\n"
        "root.destroy()\n"
        "print(folder or '', end='')\n"
    )
    try:
        proc = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=120)
        chosen = (proc.stdout or "").strip()
        if not chosen:
            return jsonify({"ok": False, "cancelled": True, "folder_path": ""})
        return jsonify({"ok": True, "cancelled": False, "folder_path": os.path.normpath(chosen)})
    except Exception as e:
        return jsonify({"ok": False, "cancelled": False, "error": f"Dialog folder tidak tersedia: {e}"}), 500


@app.route("/api/scan-folder", methods=["POST"])
def api_scan_folder():
    payload = request.get_json(silent=True) or {}
    folder = resolve_folder(payload.get("folder_path", ""))
    if not os.path.exists(folder) or not os.path.isdir(folder):
        return jsonify({"ok": False, "error": f"Folder tidak ditemukan: {folder}", "files": []}), 404
    files = []
    try:
        for entry in sorted(os.listdir(folder)):
            full_path = os.path.join(folder, entry)
            if os.path.isfile(full_path):
                ext = os.path.splitext(entry)[1].lower()
                if ext in ALLOWED_EXTENSIONS:
                    files.append({
                        "name": entry,
                        "ext": ext,
                        "is_video": ext in VIDEO_EXTENSIONS,
                        "is_gif": ext == ".gif",
                        "size_kb": round(os.path.getsize(full_path) / 1024, 1)
                    })
    except PermissionError:
        return jsonify({"ok": False, "error": "Tidak ada izin akses untuk membaca folder tersebut.", "files": []}), 403
    return jsonify({"ok": True, "resolved_path": folder, "count": len(files), "files": files})




@app.route("/api/upload-media", methods=["POST"])
def api_upload_media():
    """Accepts multipart media uploads from remote browsers (Linux/Tailscale mode)."""
    files = request.files.getlist("files")
    if not files:
        return jsonify({"ok": False, "error": "Tidak ada file yang dipilih."}), 400

    date_folder = (request.form.get("date") or now_wit().strftime("%Y-%m-%d")).strip()
    date_folder = re.sub(r"[^0-9_-]", "", date_folder) or now_wit().strftime("%Y-%m-%d")
    target_dir = os.path.join(UPLOADED_MEDIA_DIR, date_folder)
    os.makedirs(target_dir, exist_ok=True)

    saved_names = []
    for f in files:
        orig = os.path.basename(f.filename or "").strip()
        if not orig:
            continue
        ext = os.path.splitext(orig)[1].lower()
        if ext not in ALLOWED_EXTENSIONS:
            continue
        safe_base = re.sub(r"[^a-zA-Z0-9._-]", "_", os.path.splitext(orig)[0])[:60] or "media"
        final_name = f"{safe_base}{ext}"
        dest = os.path.join(target_dir, final_name)
        if os.path.exists(dest):
            final_name = f"{safe_base}_{uuid.uuid4().hex[:5]}{ext}"
            dest = os.path.join(target_dir, final_name)
        f.save(dest)
        saved_names.append(final_name)

    if not saved_names:
        return jsonify({"ok": False, "error": "Format file tidak didukung (gunakan JPG, PNG, WEBP, GIF, MP4, MOV)."}), 400

    rel_folder = f"data/uploaded_media/{date_folder}"
    return jsonify({
        "ok": True,
        "folder_path": rel_folder,
        "uploaded_files": saved_names,
        "message": f"{len(saved_names)} file berhasil diunggah ke server."
    })




@app.route("/api/delete-media", methods=["POST"])
def api_delete_media():
    """Deletes an uploaded media file safely (only inside data/uploaded_media or data/media_vault)."""
    payload = request.get_json(silent=True) or {}
    folder_raw = str(payload.get("folder_path", "")).strip()
    filename = os.path.basename(str(payload.get("filename", "")).strip())
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        return jsonify({"ok": False, "error": "Nama file tidak valid."}), 400

    folder_abs = os.path.abspath(resolve_folder(folder_raw))
    target = os.path.abspath(os.path.join(folder_abs, filename))
    allowed_roots = [os.path.abspath(UPLOADED_MEDIA_DIR), os.path.abspath(MEDIA_VAULT_DIR)]
    is_managed = any(target.startswith(root + os.sep) for root in allowed_roots)

    deleted_disk = False
    if is_managed and os.path.isfile(target):
        try:
            os.remove(target)
            deleted_disk = True
        except Exception as e:
            return jsonify({"ok": False, "error": f"Gagal menghapus file: {e}"}), 500

    return jsonify({"ok": True, "deleted_disk": deleted_disk, "filename": filename})


@app.route("/api/media", methods=["GET"])
def api_serve_media():
    folder_raw = request.args.get("folder", "")
    filename = request.args.get("file", "")
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        abort(400)
    folder = resolve_folder(folder_raw)
    target = os.path.join(folder, filename)
    if not os.path.isfile(target):
        abort(404)
    if os.path.splitext(filename)[1].lower() not in ALLOWED_EXTENSIONS:
        abort(403)
    mime, _ = mimetypes.guess_type(target)
    return send_file(target, mimetype=mime or "application/octet-stream")


# ================= POSTS / CALENDAR API =================
@app.route("/api/posts", methods=["GET"])
def api_get_posts():
    platform = request.args.get("platform", "all")
    posts, snap_obj = split_posts_and_snapshots(read_all_records())
    if cleanup_expired_vault_media(posts):
        save_posts_and_snapshots(posts, snap_obj)
    out = []
    for p in posts:
        if p.get("folder_path") == "SAMPLE_MEDIA":
            p["folder_path"] = SAMPLE_MEDIA_DIR
        vabs = get_post_vault_abs(p)
        if vabs and os.path.isdir(vabs):
            p["vault_active"] = True
            # If original source folder is gone (e.g. moved to another PC), automatically point to portable vault
            orig = resolve_folder(p.get("folder_path", ""))
            if not os.path.isdir(orig):
                p["folder_path"] = p.get("vault_dir") or f"data/media_vault/{p.get('id', '')}"
        else:
            p["vault_active"] = False
        if platform == "all" or p.get("platform", "instagram") == platform:
            out.append(p)
    return jsonify({"ok": True, "posts": out})


@app.route("/api/posts", methods=["POST"])
def api_save_post():
    payload = request.get_json(silent=True) or {}
    title = str(payload.get("commemorating_day", "")).strip()
    date_str = str(payload.get("date", "")).strip()
    time_str = str(payload.get("time", "09:00")).strip() or "09:00"
    media_files = payload.get("media_files") or []
    platform = payload.get("platform", "instagram")
    platform = "instagram"

    # Strict validation: Judul & Media wajib!
    if not title:
        return jsonify({"ok": False, "error": "Judul Postingan wajib diisi!"}), 400
    if not media_files:
        return jsonify({"ok": False, "error": "Pilih minimal 1 file media terlebih dahulu!"}), 400
    if not date_str:
        return jsonify({"ok": False, "error": "Tanggal wajib diisi!"}), 400

    today_wit = now_wit().strftime("%Y-%m-%d")
    if date_str < today_wit:
        return jsonify({"ok": False, "error": "Tanggal yang sudah lewat bersifat arsip (read-only)."}), 400

    posts, snap_obj = split_posts_and_snapshots(read_all_records())
    cfg = get_config_data()
    post_id = payload.get("id") or f"post-{uuid.uuid4().hex[:8]}"
    now_str = now_wit_str()

    existing = next((p for p in posts if p.get("id") == post_id), None)

    status = existing.get("status", "scheduled") if existing else "scheduled"
    uploaded_at = existing.get("uploaded_at", "") if existing else ""
    existing_insights = existing.get("insights") if existing else None

    content_type = payload.get("content_type", "feed_single")
    aspect_ratio = "9:16" if content_type == "story" else payload.get("aspect_ratio", "4:5")

    src_folder = resolve_folder(payload.get("folder_path", ""))
    story_files_in = payload.get("story_media_files", []) if content_type != "story" else []
    vault_rel = sync_post_media_to_vault(post_id, src_folder, media_files, story_files_in)

    new_record = {
        "id": post_id,
        "platform": platform,
        "ig_media_id": existing.get("ig_media_id", "") if existing else "",
        "date": date_str,
        "time": time_str,
        "commemorating_day": title,
        "content_type": content_type,
        "aspect_ratio": aspect_ratio,
        "folder_path": vault_rel or src_folder,
        "source_folder_path": src_folder,
        "vault_dir": vault_rel,
        "media_files": media_files,
        "media_url": existing.get("media_url", "") if existing else "",
        "permalink": existing.get("permalink", "") if existing else "",
        "caption": str(payload.get("caption", "")),
        "hashtags": str(payload.get("hashtags", "")),
        "location": str(payload.get("location", "")).strip(),
        "location_id": str(payload.get("location_id", "")).strip(),
        "also_to_story": bool(payload.get("also_to_story", False)) if content_type != "story" else False,
        "story_media_files": payload.get("story_media_files", []) if content_type != "story" else [],
        "story_caption": str(payload.get("story_caption", "")) if content_type != "story" else "",
        "status": status,
        "synced_live": bool(existing.get("synced_live", False)) if existing else False,
        "created_at": (existing.get("created_at") if existing else None) or now_str,
        "uploaded_at": uploaded_at,
        "last_error": ""
    }

    if existing_insights:
        new_record["insights"] = existing_insights

    # If schedule time has already passed (WIT), attempt REAL live publish immediately!
    auto_uploaded = False
    publish_warning = ""
    skip_auto = bool(payload.get("skip_auto_publish", False))
    if not skip_auto and status != "uploaded" and is_schedule_passed_wit(date_str, time_str):
        ok_pub, pub_msg = execute_live_publish(new_record, cfg)
        if ok_pub:
            auto_uploaded = True
            new_record["last_tg_error_notified"] = ""
            notify_telegram_publish_status(new_record, cfg, True, pub_msg)
        else:
            new_record["last_error"] = pub_msg
            publish_warning = pub_msg
            if notify_telegram_publish_status(new_record, cfg, False, pub_msg):
                new_record["last_tg_error_notified"] = pub_msg

    updated = False
    for idx, p in enumerate(posts):
        if p.get("id") == post_id:
            posts[idx] = new_record
            updated = True
            break
    if not updated:
        posts.append(new_record)

    save_posts_and_snapshots(posts, snap_obj)
    return jsonify({
        "ok": True,
        "auto_uploaded": auto_uploaded,
        "publish_warning": publish_warning,
        "post": new_record
    })


@app.route("/api/posts/<post_id>", methods=["DELETE"])
def api_delete_post(post_id):
    posts, snap_obj = split_posts_and_snapshots(read_all_records())
    target = next((p for p in posts if p.get("id") == post_id), None)
    if target and target.get("date", "") < now_wit().strftime("%Y-%m-%d"):
        return jsonify({"ok": False, "error": "Konten pada tanggal lampau tidak dapat dihapus."}), 400
    new_posts = [p for p in posts if p.get("id") != post_id]
    delete_post_vault(post_id)
    save_posts_and_snapshots(new_posts, snap_obj)
    return jsonify({"ok": True, "deleted_id": post_id})


@app.route("/api/posts/<post_id>/upload", methods=["POST"])
def api_upload_now(post_id):
    posts, snap_obj = split_posts_and_snapshots(read_all_records())
    cfg = get_config_data()

    target_idx = next((idx for idx, p in enumerate(posts) if p.get("id") == post_id), None)
    if target_idx is None:
        return jsonify({"ok": False, "error": "Konten tidak ditemukan. Simpan konten terlebih dahulu."}), 404

    post = posts[target_idx]
    if not post.get("commemorating_day", "").strip():
        return jsonify({"ok": False, "error": "Judul Postingan wajib diisi sebelum unggah."}), 400
    if not post.get("media_files"):
        return jsonify({"ok": False, "error": "Pilih minimal 1 file media sebelum unggah."}), 400

    ok_pub, pub_msg = execute_live_publish(post, cfg)
    if not ok_pub:
        post["last_error"] = pub_msg
        notify_telegram_publish_status(post, cfg, False, pub_msg)
        posts[target_idx] = post
        save_posts_and_snapshots(posts, snap_obj)
        return jsonify({"ok": False, "error": pub_msg}), 400

    post["last_tg_error_notified"] = ""
    notify_telegram_publish_status(post, cfg, True, pub_msg)
    posts[target_idx] = post
    save_posts_and_snapshots(posts, snap_obj)
    return jsonify({"ok": True, "message": pub_msg, "post": post})


# ================= INSTAGRAM GRAPH API SYNC (FULL PAGINATION + PARALLEL) =================
@app.route("/api/insights/sync", methods=["POST"])
def api_sync_insights():
    cfg = get_config_data()
    ig_user_id = (cfg.get("ig_user_id") or cfg.get("api_username") or "").strip()
    access_token = (cfg.get("api_key") or "").strip()
    if not ig_user_id or not access_token:
        return jsonify({"ok": False, "error": "Username API / IG User ID dan API Key belum diisi di menu Config."}), 400

    session = requests.Session()
    followers_count = int(cfg.get("followers_count", 0) or 0)
    try:
        r_acc = session.get(
            f"{GRAPH_API_BASE}/{ig_user_id}",
            params={"fields": "id,username,followers_count", "access_token": access_token},
            timeout=10
        )
        if r_acc.status_code == 200:
            acc_j = r_acc.json()
            followers_count = int(acc_j.get("followers_count", followers_count) or followers_count)
            cfg["followers_count"] = followers_count
            if acc_j.get("username"):
                cfg["ig_display_handle"] = acc_j.get("username")
    except Exception:
        pass

    posts, snap_obj = split_posts_and_snapshots(read_all_records())
    by_ig_id = {p.get("ig_media_id"): idx for idx, p in enumerate(posts) if p.get("ig_media_id")}

    all_media_items = []
    next_url = f"{GRAPH_API_BASE}/{ig_user_id}/media"
    next_params = {
        "fields": "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count",
        "limit": 100,
        "access_token": access_token
    }
    page_guard = 0
    try:
        while next_url and page_guard < 30:
            page_guard += 1
            r_media = session.get(next_url, params=next_params, timeout=15)
            if r_media.status_code != 200:
                err_msg = r_media.json().get("error", {}).get("message", "Gagal menarik daftar media Instagram.")
                return jsonify({"ok": False, "error": f"Instagram Graph API: {err_msg}"}), 400
            j = r_media.json()
            all_media_items.extend(j.get("data", []))
            next_url = j.get("paging", {}).get("next")
            next_params = None
    except Exception as e:
        return jsonify({"ok": False, "error": f"Gagal menarik daftar media: {e}"}), 500

    media_insights_map = {}
    with ThreadPoolExecutor(max_workers=10) as pool:
        future_map = {
            pool.submit(fetch_media_insights_session, session, str(item["id"]), "views,reach,likes,comments,saved,shares", access_token): str(item["id"])
            for item in all_media_items if item.get("id")
        }
        for fut in as_completed(future_map):
            mid = future_map[fut]
            try:
                media_insights_map[mid] = fut.result()
            except Exception:
                media_insights_map[mid] = {}

    synced_feed = 0
    for item in all_media_items:
        mid = str(item.get("id", ""))
        if not mid:
            continue
        m_ins = media_insights_map.get(mid, {})
        likes = m_ins.get("likes", item.get("like_count", 0) or 0)
        comments = m_ins.get("comments", item.get("comments_count", 0) or 0)
        saves = m_ins.get("saved", 0)
        shares = m_ins.get("shares", 0)
        reach = m_ins.get("reach", 0)
        views = m_ins.get("views", reach)
        eng_rate = calc_ig_er(likes, comments, followers_count)

        date_wit, time_wit, full_wit = parse_ig_timestamp_to_wit(item.get("timestamp", ""))
        mtype_raw = item.get("media_type", "IMAGE")
        ctype = "feed_carousel" if mtype_raw == "CAROUSEL_ALBUM" else "feed_single"
        caption = item.get("caption", "") or ""
        short_title = extract_short_title(caption, f"Postingan Feed ({date_wit})")
        thumb = item.get("thumbnail_url") or item.get("media_url") or ""
        permalink = item.get("permalink", "") or ""

        ins_obj = {
            "views": views,
            "reach": reach,
            "profile_visits": m_ins.get("profile_visits", 0),
            "likes": likes,
            "comments": comments,
            "saves": saves,
            "shares": shares,
            "engagement_rate": eng_rate
        }

        if mid in by_ig_id:
            idx = by_ig_id[mid]
            posts[idx]["insights"] = ins_obj
            posts[idx]["media_url"] = thumb or posts[idx].get("media_url", "")
            posts[idx]["permalink"] = permalink or posts[idx].get("permalink", "")
            posts[idx]["status"] = "uploaded"
            posts[idx]["synced_live"] = True
            if not posts[idx].get("commemorating_day"):
                posts[idx]["commemorating_day"] = short_title
        else:
            posts.append({
                "id": f"ig-{mid}",
                "platform": "instagram",
                "ig_media_id": mid,
                "date": date_wit,
                "time": time_wit,
                "commemorating_day": short_title,
                "content_type": ctype,
                "aspect_ratio": "4:5",
                "folder_path": "",
                "media_files": [],
                "media_url": thumb,
                "permalink": permalink,
                "caption": caption,
                "hashtags": "",
                "location": "",
                "also_to_story": False,
                "story_media_files": [],
                "story_caption": "",
                "status": "uploaded",
                "synced_live": True,
                "created_at": full_wit,
                "uploaded_at": full_wit,
                "insights": ins_obj
            })
            by_ig_id[mid] = len(posts) - 1
        synced_feed += 1

    live_feed_ids = {str(item.get("id", "")) for item in all_media_items if item.get("id")}
    live_story_ids = set()
    stories_fetched_ok = False
    synced_stories = 0
    try:
        r_stories = session.get(
            f"{GRAPH_API_BASE}/{ig_user_id}/stories",
            params={"fields": "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp", "access_token": access_token},
            timeout=12
        )
        if r_stories.status_code == 200:
            stories_fetched_ok = True
            story_items = r_stories.json().get("data", [])
            live_story_ids = {str(st.get("id", "")) for st in story_items if st.get("id")}
            story_ins_map = {}
            with ThreadPoolExecutor(max_workers=6) as pool:
                fmap = {
                    pool.submit(fetch_media_insights_session, session, str(st["id"]), "views,reach,replies,shares,profile_visits", access_token): str(st["id"])
                    for st in story_items if st.get("id")
                }
                for fut in as_completed(fmap):
                    story_ins_map[fmap[fut]] = fut.result()

            for item in story_items:
                sid = str(item.get("id", ""))
                if not sid:
                    continue
                s_ins = story_ins_map.get(sid, {})
                replies = s_ins.get("replies", 0)
                shares = s_ins.get("shares", 0)
                reach = s_ins.get("reach", 0)
                views = s_ins.get("views", reach)
                profile_visits = s_ins.get("profile_visits", 0)
                eng_rate = calc_ig_er(0, replies, followers_count)

                date_wit, time_wit, full_wit = parse_ig_timestamp_to_wit(item.get("timestamp", ""))
                thumb = item.get("thumbnail_url") or item.get("media_url") or ""
                caption = item.get("caption", "") or ""
                permalink = item.get("permalink", "") or ""

                ins_obj = {
                    "views": views,
                    "reach": reach,
                    "profile_visits": profile_visits,
                    "likes": 0,
                    "comments": replies,
                    "saves": 0,
                    "shares": shares,
                    "engagement_rate": eng_rate
                }
                if sid in by_ig_id:
                    idx = by_ig_id[sid]
                    posts[idx]["insights"] = ins_obj
                    posts[idx]["media_url"] = thumb or posts[idx].get("media_url", "")
                    posts[idx]["permalink"] = permalink or posts[idx].get("permalink", "")
                    posts[idx]["status"] = "uploaded"
                    posts[idx]["synced_live"] = True
                else:
                    posts.append({
                        "id": f"ig-story-{sid}",
                        "platform": "instagram",
                        "ig_media_id": sid,
                        "date": date_wit,
                        "time": time_wit,
                        "commemorating_day": f"Story IG ({time_wit} WIT)",
                        "content_type": "story",
                        "aspect_ratio": "9:16",
                        "folder_path": "",
                        "media_files": [],
                        "media_url": thumb,
                        "permalink": permalink,
                        "caption": caption,
                        "hashtags": "",
                        "location": "",
                        "also_to_story": False,
                        "story_media_files": [],
                        "story_caption": "",
                        "status": "uploaded",
                        "synced_live": True,
                        "created_at": full_wit,
                        "uploaded_at": full_wit,
                        "insights": ins_obj
                    })
                    by_ig_id[sid] = len(posts) - 1
                synced_stories += 1
    except Exception:
        pass

    daily_profile_views = cfg.get("daily_profile_views") or {}
    synced_days = 0
    try:
        since_ts = int((now_wit() - timedelta(days=30)).timestamp())
        until_ts = int(now_wit().timestamp())
        r_prof = session.get(
            f"{GRAPH_API_BASE}/{ig_user_id}/insights",
            params={"metric": "profile_views", "period": "day", "since": since_ts, "until": until_ts, "access_token": access_token},
            timeout=12
        )
        if r_prof.status_code == 200:
            for metric_item in r_prof.json().get("data", []):
                if metric_item.get("name") == "profile_views":
                    for v in metric_item.get("values", []):
                        d_wit, _, _ = parse_ig_timestamp_to_wit(v.get("end_time", ""))
                        daily_profile_views[d_wit] = int(v.get("value", 0) or 0)
                        synced_days += 1
    except Exception:
        pass

    # RECONCILIATION: Remove local 'uploaded' IG posts that were deleted or no longer exist on Instagram
    cleaned_posts = []
    removed_count = 0
    for p in posts:
        if p.get("platform", "instagram") == "instagram" and p.get("status") == "uploaded":
            mid = str(p.get("ig_media_id") or "")
            is_story = (p.get("content_type") == "story")
            if is_story:
                # If Story is < 24h old and NOT present in live /stories, it was deleted/missing on IG -> remove
                if stories_fetched_ok and is_within_24h_wit(p.get("date", ""), p.get("time", "")):
                    if not mid or mid not in live_story_ids:
                        delete_post_vault(p.get("id"))
                        removed_count += 1
                        continue
            else:
                # Feed/Carousel: if NOT present in live /media, it was deleted/missing on IG -> remove
                if not mid or mid not in live_feed_ids:
                    delete_post_vault(p.get("id"))
                    removed_count += 1
                    continue
            ensure_insights(p, followers_count)
        cleaned_posts.append(p)

    posts = cleaned_posts
    cleanup_expired_vault_media(posts)
    save_posts_and_snapshots(posts, snap_obj)
    cfg["daily_profile_views"] = daily_profile_views
    cfg["last_synced"] = now_wit_str()
    write_json(CONFIG_FILE, cfg)

    msg_extra = f", {removed_count} konten terhapus dibersihkan." if removed_count > 0 else "."
    return jsonify({
        "ok": True,
        "followers_count": followers_count,
        "synced_feed": synced_feed,
        "synced_stories": synced_stories,
        "removed_count": removed_count,
        "synced_days": synced_days,
        "last_synced": cfg["last_synced"],
        "message": f"Sinkronisasi IG selesai: {synced_feed} Feed/Carousel, {synced_stories} Story aktif{msg_extra}"
    })


# ================= INSIGHTS READ API =================
@app.route("/api/insights", methods=["GET"])
def api_get_insights():
    platform = "instagram"
    period = request.args.get("period", "30d")
    posts, snap_obj = split_posts_and_snapshots(read_all_records())
    cfg = get_config_data()
    today = now_wit().date()

    if period == "ytd":
        max_days = (today - datetime(today.year, 1, 1).date()).days + 1
    elif period == "all":
        max_days = 99999
    else:
        period_days_map = {"7d": 7, "30d": 30, "1y": 365}
        max_days = period_days_map.get(period, 30)

    followers_count = int(cfg.get("followers_count", 0) or 0)
    last_synced = cfg.get("last_synced", "")

    uploaded = []
    for p in posts:
        if p.get("platform", "instagram") != platform:
            continue
        # Only show posts that are truly uploaded & verified live
        is_verified = bool(p.get("ig_media_id") or p.get("synced_live"))
        if p.get("status") == "uploaded" and is_verified:
            if p.get("folder_path") == "SAMPLE_MEDIA":
                p["folder_path"] = SAMPLE_MEDIA_DIR
            ins = ensure_insights(p, followers_count)
            try:
                p_date = datetime.strptime(p.get("date", ""), "%Y-%m-%d").date()
            except Exception:
                p_date = today

            if (today - p_date).days > max_days:
                continue

            short_title = extract_short_title(
                p.get("commemorating_day") or p.get("caption", ""),
                f"Postingan ({p.get('date', '')})"
            )

            uploaded.append({
                "id": p.get("id"),
                "platform": platform,
                "date": p.get("date"),
                "time": p.get("time"),
                "commemorating_day": short_title,
                "content_type": p.get("content_type"),
                "also_to_story": bool(p.get("also_to_story", False)),
                "folder_path": p.get("folder_path"),
                "media_files": p.get("media_files", []),
                "media_url": p.get("media_url", ""),
                "permalink": p.get("permalink", ""),
                "caption": p.get("caption", ""),
                "uploaded_at": p.get("uploaded_at", ""),
                "insights": ins
            })

    uploaded.sort(key=lambda x: (x.get("date", ""), x.get("time", "")), reverse=True)

    totals = {
        "posts_count": len(uploaded),
        "followers_count": followers_count,
        "views": sum(x["insights"].get("views", 0) for x in uploaded),
        "reach": sum(x["insights"].get("reach", 0) for x in uploaded),
        "profile_visits": 0,
        "likes": sum(x["insights"].get("likes", 0) for x in uploaded),
        "comments": sum(x["insights"].get("comments", 0) for x in uploaded),
        "saves": sum(x["insights"].get("saves", 0) for x in uploaded),
        "shares": sum(x["insights"].get("shares", 0) for x in uploaded)
    }
    totals["interactions"] = totals["likes"] + totals["comments"] + totals["saves"] + totals["shares"]

    series = []
    if True:
        daily_pv_cache = cfg.get("daily_profile_views") or {}
        cached_period_visits = 0
        for d_str, val in daily_pv_cache.items():
            try:
                d_obj = datetime.strptime(d_str, "%Y-%m-%d").date()
                if 0 <= (today - d_obj).days <= max_days:
                    cached_period_visits += int(val or 0)
            except Exception:
                pass
        post_visits_sum = sum(x["insights"].get("profile_visits", 0) for x in uploaded)
        totals["profile_visits"] = cached_period_visits if cached_period_visits > 0 else post_visits_sum

        date_map = {}
        for x in uploaded:
            d = x.get("date", "")
            if d not in date_map:
                date_map[d] = {"views": 0, "visits": 0}
            date_map[d]["views"] += x["insights"].get("views", 0)
            date_map[d]["visits"] += x["insights"].get("profile_visits", 0)

        if period in ("1y", "ytd", "all"):
            months_list = []
            if period == "ytd":
                for m in range(1, today.month + 1):
                    months_list.append((today.year, m))
            elif period == "all":
                valid_dates = [x.get("date", "") for x in uploaded if len(x.get("date", "")) >= 7]
                if valid_dates:
                    min_d = min(valid_dates)
                    sy, sm = int(min_d[:4]), int(min_d[5:7])
                else:
                    sy, sm = today.year, 1
                cy, cm = sy, sm
                while (cy < today.year) or (cy == today.year and cm <= today.month):
                    months_list.append((cy, cm))
                    cm += 1
                    if cm > 12:
                        cm = 1
                        cy += 1
            else:
                for offset in range(11, -1, -1):
                    y, m = today.year, today.month - offset
                    while m <= 0:
                        m += 12
                        y -= 1
                    months_list.append((y, m))

            for y, m in months_list:
                ym = f"{y}-{m:02d}"
                mv = sum(v["views"] for k, v in date_map.items() if k.startswith(ym))
                mpv = sum(val for k, val in daily_pv_cache.items() if k.startswith(ym))
                if mpv == 0:
                    mpv = sum(v["visits"] for k, v in date_map.items() if k.startswith(ym))
                series.append({"date": ym, "label": f"{m:02d}/{str(y)[-2:]}", "views": mv, "visits": mpv})
        else:
            days_span = 7 if period == "7d" else 14
            for offset in range(days_span - 1, -1, -1):
                d_obj = today - timedelta(days=offset)
                iso = d_obj.strftime("%Y-%m-%d")
                series.append({
                    "date": iso,
                    "label": d_obj.strftime("%d/%m"),
                    "views": date_map.get(iso, {}).get("views", 0),
                    "visits": daily_pv_cache.get(iso, date_map.get(iso, {}).get("visits", 0))
                })

    return jsonify({
        "ok": True,
        "platform": platform,
        "period": period,
        "last_synced": last_synced,
        "followers_count": followers_count,
        "totals": totals,
        "series": series,
        "posts": uploaded
    })


if __name__ == "__main__":
    # Clean expired (>24h post-upload) & orphaned vault files on startup
    cleanup_expired_vault_media()
    # Start lightweight background auto-publisher for scheduled posts (WIT)
    sched_thread = threading.Thread(target=auto_publish_scheduler_loop, daemon=True)
    sched_thread.start()

    print("===================================================================")
    print("  Dashboard Pengaturan Sosial Media Stasiun Geofisika Saumlaki")
    bind_host = os.environ.get("IG_HOST", "0.0.0.0")
    bind_port = int(os.environ.get("IG_PORT", "5050"))
    print(f"  Server aktif di: http://{bind_host}:{bind_port} (Lokal: http://127.0.0.1:{bind_port})")
    print("  Tekan CTRL+C untuk menghentikan server.")
    print("===================================================================")
    app.run(host=bind_host, port=bind_port, debug=False, threaded=True)
