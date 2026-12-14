#!/bin/bash
# SubmitFleet runner browser on bonita: the flatpak Ungoogled Chromium, which brings its own
# sandbox (the Playwright Chromium has none here: Ubuntu AppArmor blocks unprivileged userns).
# Rewrites the two runner flags the flatpak needs differently, passes the rest through.
APP=io.github.ungoogled_software.ungoogled_chromium
args=()
for a in "$@"; do
  case "$a" in
    --user-data-dir=*) a="--user-data-dir=$HOME/.var/app/$APP/sf-chrome" ;;
    --ozone-platform-hint=*) a="--ozone-platform=wayland" ;;
  esac
  args+=("$a")
done
exec flatpak run --socket=wayland "$APP" "${args[@]}"
