#!/usr/bin/env bash
# Sanity checks for the static site: each page must be a complete HTML
# document, and every local asset it references must exist.
set -euo pipefail
cd "$(dirname "$0")/.."

fail=0
for page in index.html card.html sales.html club.html prebook.html privacy.html; do
  [ -f "$page" ] || { echo "$page missing"; fail=1; continue; }

  for tag in '<!DOCTYPE html>' '<html lang=' '<head>' '</head>' '<body>' '</body>' '</html>' '<title>'; do
    grep -qi -- "$tag" "$page" || { echo "$page: missing $tag"; fail=1; }
  done

  # Local src/href/srcset targets (skip absolute URLs, anchors, mailto/tel, routes).
  { grep -oE '(src|href)="[^"]+"' "$page" | sed -E 's/^(src|href)="([^"]+)"$/\2/'
    grep -oE '(srcset|imagesrcset)="[^"]+"' "$page" | sed -E 's/^[a-z]+="([^"]+)"$/\1/' | tr ',' '\n' | awk '{print $1}'
    grep -oE 'url\(/[^)]+\)' "$page" | sed -E 's/^url\(\/?([^)]+)\)$/\1/'
  } | sed -E 's#^/##; s/[?#].*$//' | sort -u |
    grep -vE "['+]" |   # URLs built in scripts ('/images/menu/' + name + ...)
    grep -vE '^(\$\{|https?:|//|mailto:|tel:|_vercel/|privacy$|card$|sales$|club$|prebook$|$)' |
    while read -r path; do
      [ -f "$path" ] || { echo "Missing asset referenced in $page: $path"; exit 1; }
    done || fail=1
done

# /prebook runs under a strict Content-Security-Policy (vercel.json): its one inline script must match the hash there.
inline=$(grep -oE '<script>[^<]*</script>' prebook.html | sed -E 's#^<script>(.*)</script>$#\1#')
hash="sha256-$(printf '%s' "$inline" | openssl dgst -sha256 -binary | base64)"
grep -qF "'$hash'" vercel.json || { echo "prebook.html: inline script changed; put '$hash' in the /prebook Content-Security-Policy in vercel.json"; fail=1; }
[ "$(grep -cE '<script>' prebook.html)" -le 1 ] || { echo "prebook.html: only one inline script is allowed (CSP)"; fail=1; }
grep -q 'https://pedalplate.in/prebook' sitemap.xml || { echo "sitemap.xml: /prebook missing"; fail=1; }

[ "$fail" -eq 0 ] && echo "Site checks passed." || exit 1
