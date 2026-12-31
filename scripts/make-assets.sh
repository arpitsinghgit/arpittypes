#!/usr/bin/env bash
# Regenerates the PWA icons and the social preview card.
# Requires ImageMagick with the DejaVu fonts (both present on most Linux boxes,
# and on the CI image used here). Run: bash scripts/make-assets.sh
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p assets

MONO_BOLD="DejaVu-Sans-Mono-Bold"
MONO="DejaVu-Sans-Mono"

# ---------------------------------------------------------------- app icons
# Rounded neon monogram, 512 and 192.
for size in 512 192; do
  radius=$(( size * 22 / 100 ))
  points=$(( size * 41 / 100 ))
  convert -size "${size}x${size}" xc:none \
    -fill '#0f0c29' -draw "roundrectangle 0,0 $((size-1)),$((size-1)) ${radius},${radius}" \
    -fill '#302b63' -draw "circle $((size*70/100)),$((size*30/100)) $((size*112/100)),$((size*30/100))" \
    -fill '#00f0ff' -font "$MONO_BOLD" -pointsize "$points" \
    -gravity center -annotate +0-$((size*4/100)) 'AT' \
    -fill '#00f0ff' -draw "rectangle $((size*29/100)),$((size*77/100)) $((size*71/100)),$((size*80/100))" \
    "assets/icon-${size}.png"
done

# Maskable variant: full bleed (no transparency) with a safe-zone inset.
convert -size 512x512 xc:'#120f2e' \
  -fill '#302b63' -draw "circle 380,120 512,120" \
  -fill '#0b0920' -draw "circle 90,440 240,440" \
  -fill '#00f0ff' -font "$MONO_BOLD" -pointsize 170 \
  -gravity center -annotate +0-30 'AT' \
  -fill '#00f0ff' -draw "rectangle 140,330 372,348" \
  "assets/icon-maskable-512.png"

# ------------------------------------------------------------------ og card
# 1200x630 social preview, matching the app's results screen.
convert -size 1200x630 gradient:'#1a1440-#07050f' \
  -fill '#302b63' -draw "circle 980,120 1420,120" \
  -fill '#00f0ff' -font "$MONO_BOLD" -pointsize 30 -annotate +72+96 'ARPITTYPES' \
  -fill '#8b93b5' -font "$MONO" -pointsize 24 -annotate +72+140 '// typing test' \
  -fill '#ffffff' -font "$MONO_BOLD" -pointsize 190 -annotate +64+372 '120' \
  -fill '#00f0ff' -font "$MONO_BOLD" -pointsize 46 -annotate +430+372 'wpm' \
  -fill '#8b93b5' -font "$MONO" -pointsize 26 -annotate +72+430 'wpm · accuracy · consistency · ghost race · drills' \
  -fill '#00f0ff' -draw "rectangle 72,470 300,478" \
  -fill '#8b93b5' -font "$MONO" -pointsize 22 -annotate +72+560 'arpittypes.vercel.app' \
  "assets/og.png"

ls -l assets
