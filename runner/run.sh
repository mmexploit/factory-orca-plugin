#!/bin/bash
# Runs one headless agent in the current worktree. Usage: run.sh <run-dir>
# Reads from the run dir: argv (NUL separated), prompt, check (optional shell command) and cwd (optional folder to work in).
# Writes: pid, out, err, check.out, check.exit, and exit. "exit" comes last, so without it the run was killed.
R="$1"; HERE="$(cd "$(dirname "$0")" && pwd)"
[ -f "$R/cwd" ] && { cd "$(cat "$R/cwd")" || exit 1; }
args=(); while IFS= read -r -d '' a; do args+=("$a"); done < "$R/argv"
echo $$ > "$R/pid"
# In the plugin, the code is plain JavaScript.
P="$HERE/../src/pretty.ts"; [ -f "$P" ] || P="$HERE/../lib/pretty.js"
show() { if command -v node > /dev/null; then node "$P"; else cat > /dev/null; fi; }
"${args[@]}" < "$R/prompt" 2> >(tee "$R/err" >&2) | tee "$R/out" | show
code="${PIPESTATUS[0]}"
if [ "$code" = 0 ] && [ -f "$R/check" ]; then
  echo "== Checking: $(cat "$R/check")"
  bash "$R/check" < /dev/null 2>&1 | tee "$R/check.out"
  echo "${PIPESTATUS[0]}" > "$R/check.exit"
fi
echo "$code" > "$R/exit.tmp" && mv "$R/exit.tmp" "$R/exit"
