#!/usr/bin/env bash
# Format, lint and typecheck gate for the Python code and the frontend.
set -euo pipefail
cd "$(dirname "$0")"

# A ruff config inside a subdirectory *replaces* this project's rules for every file beneath it
# rather than adding to them, so one appearing under `tests` silently drops the whole `select` list
# there. Exemptions belong in `[tool.ruff.lint.per-file-ignores]`.
shadowing=$(find . -type d \( -name ".*" ! -name . -o -name node_modules \) -prune -o -path "./*/*" \( -name pyproject.toml -o -name ruff.toml -o -name .ruff.toml \) -print)
if [ -n "$shadowing" ]; then
    echo "Ruff config below the project root overrides its rules for everything under it:" >&2
    echo "$shadowing" >&2
    exit 1
fi

uv run ruff check --select I --fix .
uv run ruff format .
uv run ruff check .
uv run ty check .

# The frontend's typecheck runs as part of its build.
npm --prefix frontend run format
npm --prefix frontend run lint
npm --prefix frontend run build
