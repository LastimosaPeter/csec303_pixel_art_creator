#!/usr/bin/env bash
cd "$(dirname "$0")"
echo "CSEC.303 | Pixel Art Creator is starting at http://localhost:8000"
echo "Press Ctrl+C to stop the local server."
python3 -m http.server 8000
