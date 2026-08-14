from __future__ import annotations

import http.server
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

HOST = "127.0.0.1"
PREFERRED_PORT = 8000
MAX_PORT = 8099
ROOT = Path(__file__).resolve().parent


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    """Serve the project folder and prevent stale browser assets during development."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()


def port_available(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((HOST, port))
        except OSError:
            return False
    return True


def choose_port(preferred: int) -> int:
    for port in range(preferred, MAX_PORT + 1):
        if port_available(port):
            return port
    raise RuntimeError(f"No free localhost port was found between {preferred} and {MAX_PORT}.")


def open_browser(url: str) -> None:
    time.sleep(0.65)
    webbrowser.open(url, new=2)


def main() -> int:
    preferred = PREFERRED_PORT
    if len(sys.argv) > 1:
        try:
            preferred = int(sys.argv[1])
        except ValueError:
            pass

    try:
        port = choose_port(preferred)
    except RuntimeError as exc:
        print(f"\nERROR: {exc}\n")
        input("Press Enter to close...")
        return 1

    if port != preferred:
        print(f"NOTICE: localhost:{preferred} is already in use.")
        print(f"An older local server may still be running, so this copy will use port {port} instead.")

    fresh = int(time.time())
    url = f"http://{HOST}:{port}/?fresh={fresh}"

    server = http.server.ThreadingHTTPServer((HOST, port), NoCacheHandler)
    server.daemon_threads = True

    print()
    print("CSEC.303 | Pixel Art Creator")
    print(f"Serving THIS folder: {ROOT}")
    print(f"Opening: {url}")
    print("Browser caching is disabled for this local server.")
    print("Press Ctrl+C or close this window to stop the server.")
    print()

    threading.Thread(target=open_browser, args=(url,), daemon=True).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping local server...")
    finally:
        server.server_close()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
