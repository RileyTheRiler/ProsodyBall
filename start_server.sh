#!/bin/bash
set -eu
cd "$(dirname "$0")"
PORT="${PORT:-8000}" node tools/local-app.mjs &
echo $! > server.pid
