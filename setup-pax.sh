#!/bin/bash
# Install the /pax skill for Manager Assistant
# Run this once on any LinkedIn machine to get access to /pax in Claude Code

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC="$SCRIPT_DIR/.claude/commands/pax.md"
DEST="$HOME/.claude/commands/pax.md"

mkdir -p "$(dirname "$DEST")"
cp "$SRC" "$DEST"

echo ""
echo "Done! /pax is ready."
echo "Run 'claude' from any directory and use /pax to query the team task board."
echo ""
echo "Example: /pax what is zhju working on?"
