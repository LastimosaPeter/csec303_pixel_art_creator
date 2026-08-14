#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
python3 "$(pwd)/local_server.py" 8000
