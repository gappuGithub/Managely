#!/bin/bash
# Install the /pax skill for Manager Assistant
# Run this once on any LinkedIn machine to get access to /pax in Claude Code

set -e

DEST="$HOME/.claude/commands/pax.md"
mkdir -p "$(dirname "$DEST")"

curl -fsSL \
  "https://raw.githubusercontent.com/viagniho_LinkedIn/Managely/main/.claude/commands/pax.md" \
  -o "$DEST"

echo ""
echo "Done! /pax is ready."
echo "Run 'claude' from any directory and use /pax to query the team task board."
echo ""
echo "Example: /pax what is zhju working on?"
