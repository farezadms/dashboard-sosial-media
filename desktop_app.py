import os
import sys
import time
import socket
import threading
import subprocess
import urllib.request

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
APP_URL = "http://127.0.0.1:5050"
HOST = "127.0.0.1"
PORT = 5050


def is_port_open(host, port, timeout=0.5):
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def wait_for_server(timeout_sec=20.0):
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        if is_port_open(HOST, PORT, timeout=0.4):
            try:
                with urllib.request.urlopen(APP_URL, timeout=1.5) as resp:
                    if resp.status == 200:
                        return True
            except Exception:
                pass
        time.sleep(0.25)
    return False


def start_flask_in_thread():
    import app as flask_app_module
    flask_app_module.cleanup_expired_vault_media()
    sched_thread = threading.Thread(target=flask_app_module.auto_publish_scheduler_loop, daemon=True)
    sched_thread.start()
    flask_app_module.app.run(host=HOST, port=PORT, debug=False, use_reloader=False)


def find_chromium_browser():
    candidates = [
        os.path.join(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"), r"Microsoft\Edge\Application\msedge.exe"),
        os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), r"Microsoft\Edge\Application\msedge.exe"),
        os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), r"Google\Chrome\Application\chrome.exe"),
        os.path.join(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"), r"Google\Chrome\Application\chrome.exe"),
        os.path.join(os.environ.get("LocalAppData", ""), r"Google\Chrome\Application\chrome.exe"),
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    return ""


def main():
    os.chdir(BASE_DIR)
    if BASE_DIR not in sys.path:
        sys.path.insert(0, BASE_DIR)

    # Start Flask server in daemon thread if port is not already listening
    if not is_port_open(HOST, PORT):
        srv_thread = threading.Thread(target=start_flask_in_thread, daemon=True)
        srv_thread.start()
        wait_for_server(timeout_sec=20.0)

    # Try native desktop window (pywebview) first for true standalone app UI
    try:
        import webview  # type: ignore
        window = webview.create_window(
            title="Dashboard Pengaturan Sosial Media - Stasiun Geofisika Saumlaki",
            url=APP_URL,
            width=1380,
            height=880,
            min_size=(1024, 680),
        )
        webview.start(gui="edgechromium", debug=False)
        return
    except Exception:
        pass

    # Fallback: dedicated standalone App Mode window (no address bar, isolated profile)
    browser = find_chromium_browser()
    if browser:
        profile_dir = os.path.join(os.environ.get("LocalAppData", BASE_DIR), "BMKG_IG_Manager_Desktop")
        os.makedirs(profile_dir, exist_ok=True)
        proc = subprocess.Popen([
            browser,
            f"--app={APP_URL}",
            f"--user-data-dir={profile_dir}",
            "--window-size=1380,880",
            "--no-first-run",
        ])
        try:
            proc.wait()
        except KeyboardInterrupt:
            pass
    else:
        import tkinter as tk
        from tkinter import messagebox
        root = tk.Tk()
        root.withdraw()
        messagebox.showinfo(
            "Dashboard Sosial Media",
            f"Server aktif di {APP_URL}\nBrowser Edge/Chrome tidak ditemukan."
        )
        root.destroy()


if __name__ == "__main__":
    main()
