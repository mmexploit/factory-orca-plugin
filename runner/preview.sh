#!/bin/bash
# Runs a project's app for a card, in the current worktree. Usage: preview.sh <dir>
# Reads command and port from the dir, and writes pid, out and, once the app ended, exit.
D="$1"; echo $$ > "$D/pid"
export PORT="$(cat "$D/port")" BROWSER=none
bash "$D/command" < /dev/null 2>&1 | tee "$D/out"
echo "${PIPESTATUS[0]}" > "$D/exit"
