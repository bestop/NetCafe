#!/usr/bin/env sh
# Recompile /assets/sal.css from the Tailwind classes used in /sal.html.
# Needs Node.js (npx downloads the pinned Tailwind CLI on first use); run from anywhere.
set -e
cd "$(dirname "$0")/../.."
npx --yes tailwindcss@3.4.17 -c tools/sal/tailwind.config.js -i tools/sal/tailwind.in.css -o assets/sal.css --minify
echo "wrote assets/sal.css ($(wc -c < assets/sal.css) bytes)"
