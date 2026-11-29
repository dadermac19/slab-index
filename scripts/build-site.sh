#!/usr/bin/env bash
# Wrap the page (written without <html>/<head>) into a full document for GitHub Pages.
set -euo pipefail
rm -rf _site && mkdir -p _site && cp -r site/* _site/
{
  printf '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%%}[hidden]{display:none!important}</style></head><body>\n'
  cat site/index.html
  printf '\n</body></html>\n'
} > _site/index.html
touch _site/.nojekyll
