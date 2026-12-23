#!/bin/bash
# Usage: record-side-handoff.sh <project|workspace-path|spoke-vault-path> <topic> <role> <summary> [-]
# With "-" the full report is read from stdin and written under the summary as is.
# Writes a durable handoff record where `squadrant workspace new` says a report goes; without that command (or for a
# project it does not know) to workspace/<project>/side-handoffs/<topic-slug>.md. Only the basename of the first arg is used.
set -euo pipefail

TARGET="${1:?Usage: record-side-handoff.sh <project-or-vault-path> <topic> <role> <summary>}"
VAULT="${SQUADRANT_WORKSPACE_DIR:-$HOME/squadrant/workspace}/$(basename "$TARGET")"
TOPIC="${2:?}"
ROLE="${3:?}"
SUMMARY="${4:?}"
BODY=$(mktemp)
trap 'rm -f "$BODY"' EXIT
if [[ "${5:-}" == "-" ]]; then cat > "$BODY"; fi
DATE=$(date +"%Y-%m-%d")
SLUG=$(echo "$TOPIC" | head -c 60 | tr ' ' '-' | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9-]//g')
FILENAME=$(squadrant workspace new --kind report --project "$(basename "$TARGET")" --title "handoff ${TOPIC}" 2>/dev/null </dev/null || true)
if [[ "$FILENAME" != /* ]]; then
  FILENAME="${VAULT}/side-handoffs/${SLUG}.md"
  mkdir -p "${VAULT}/side-handoffs"
fi

# Claim a free name: an earlier report is never overwritten.
BASE="${FILENAME%.md}"
N=1
set -C
until { true > "$FILENAME"; } 2>/dev/null; do
  N=$((N + 1))
  [[ $N -le 100 ]] || { echo "record-side-handoff: cannot write ${BASE}.md" >&2; exit 1; }
  FILENAME="${BASE}-${N}.md"
done
set +C

cat > "$FILENAME" << EOF
---
type: side-handoff
role: ${ROLE}
date: ${DATE}
topic: ${TOPIC}
---

## Summary
${SUMMARY}
EOF
if [[ -s "$BODY" ]]; then
  echo >> "$FILENAME"
  cat "$BODY" >> "$FILENAME"
fi

echo "Recorded side handoff: $FILENAME"
