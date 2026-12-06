#!/usr/bin/env bash
# Shim: la gate est livree dans l'image (/etc/review-gate.sh) ; cette copie du depot relaie pour le hook pre-commit et la CI.
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$here/../opencode_vscode/review-gate.sh" "$@"
