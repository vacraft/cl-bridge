#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

echo "==> Checking required files"
required_files=(
  "index.html"
  "styles.css"
  "script.js"
  "admin.html"
  "admin.js"
  "server.js"
  "assets/media/saures-scheme-desktop.webp"
  "assets/media/saures-scheme-mobile.webp"
  "scripts/deploy-update.sh"
)

for file in "${required_files[@]}"; do
  if [[ ! -f "${file}" ]]; then
    echo "Missing required file: ${file}" >&2
    exit 1
  fi
done

echo "==> Checking JavaScript syntax"
node --check server.js
node --check script.js
node --check admin.js

echo "==> Checking package metadata"
node -e "JSON.parse(require('fs').readFileSync('package.json', 'utf8'))"

echo "==> Checking key markup hooks"
grep -q 'id="services"' index.html
grep -q 'id="saures-system"' index.html
grep -q 'saures-scheme-mobile.webp' index.html
grep -q 'saures-scheme-desktop.webp' index.html
grep -q 'id="lead-form"' index.html
grep -q 'id="phone-link-header"' index.html

echo "==> Checking server routes"
grep -q "app.post('/api/leads'" server.js
grep -q "app.get('/api/site-config'" server.js
grep -q "app.post('/api/admin/config'" server.js
grep -q "app.post('/api/admin/upload-image'" server.js
grep -q "app.get('/admin.js', requireAdmin" server.js
grep -q "express.static(path.join(__dirname, 'assets')" server.js
if grep -q "express.static(__dirname)" server.js; then
  echo "Unsafe static root detected: express.static(__dirname)" >&2
  exit 1
fi

echo "==> Checking git working tree summary"
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git status --short
else
  echo "Skipping git status: not a git repository"
fi

echo "==> Site check completed"
