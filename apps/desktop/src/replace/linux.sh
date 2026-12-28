#!/bin/sh
# Puts the new version of the app in the place of the one that is quitting, on Linux (M19 §5):
#
#     sh replace.sh <pid of the app> <the AppImage> <the new one> <file the new one writes once it is up> [<arguments>…]
#
# Renaming a file over another is one step, so there is an app at every moment. The old one is kept
# beside the new one until that is up; if it ends before, the old one comes back.
old=$1 app=$2 new=$3 up=$4
shift 4

put() { # beside the app first: a rename is only one step within a disk
  cp "$1" "$app.new" && chmod 755 "$app.new" && mv -f "$app.new" "$app" && return
  rm -f "$app.new"
  return 1
}

while kill -0 "$old" 2>/dev/null; do sleep 0.1; done
if ! { cp "$app" "$new.old" && put "$new"; }; then
  "$app" "$@" >/dev/null 2>&1 &
  exit 1
fi
"$app" "$@" >/dev/null 2>&1 &
opened=$!
# However long it takes: only one that ended did not come up.
until [ -e "$up" ]; do
  if ! kill -0 "$opened" 2>/dev/null && [ ! -e "$up" ]; then
    echo 'replace: the new version ended, going back' >&2
    put "$new.old"
    "$app" "$@" >/dev/null 2>&1 &
    exit 1
  fi
  sleep 0.1
done
