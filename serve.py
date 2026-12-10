#!/usr/bin/env python3
"""Preview the page locally: python3 serve.py [port]. Like `python3 -m http.server -d web`, but every response
says Cache-Control: no-cache, so a reload always picks up new data and edits."""
import functools
import http.server
import sys
from pathlib import Path


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8041
    web = Path(__file__).resolve().parent / "web"
    http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=str(web))).serve_forever()
