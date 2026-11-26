#!/usr/bin/env bash
# Install VSCrack for the current user: ~/.local/bin/vscrack, an app-menu entry
# and a desktop shortcut. Run from the extracted release folder.
set -e
exec "$(cd "$(dirname "$0")" && pwd)/vscrack" --install
