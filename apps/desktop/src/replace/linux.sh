#!/bin/sh
# Puts the new version of the app in the place of the one that is quitting, on Linux (M19 §5):
#
#     sh replace.sh <pid of the app> <the AppImage> <the new one> <version of the new one> <up> <outcome> [<arguments>…]
#
# Renaming a file over another is one step, so there is an app at every moment. The old one is kept
# beside the new one until that is up, which it says by writing its version to `up`; if it ends
# before, the old one comes back. When the old one stays, `outcome` says why, before that opens:
# `failed` when the new one ran and ended, `kept` when it never ran.
old=$1 app=$2 new=$3 version=$4 up=$5 outcome=$6
shift 6

put() { # beside the app first: a rename is only one step within a disk
  cp "$1" "$app.new" && chmod 755 "$app.new" && mv -f "$app.new" "$app" && return
  rm -f "$app.new"
  return 1
}
is_up() { # another version may have written it
  [ "$(cat "$up" 2>/dev/null)" = "$version" ]
}

while kill -0 "$old" 2>/dev/null; do sleep 0.1; done
if ! { cp "$app" "$new.old" && put "$new"; }; then
  printf kept >"$outcome"
  "$app" "$@" >/dev/null 2>&1 &
  exit 1
fi
"$app" "$@" >/dev/null 2>&1 &
opened=$!
# However long it takes: only one that ended did not come up.
until is_up; do
  if ! kill -0 "$opened" 2>/dev/null; then
    # It leaves in good order when the user has opened the same one meanwhile: that is on its way.
    if wait "$opened"; then
      tries=0
      until is_up || [ "$tries" -ge 300 ]; do sleep 0.1; tries=$((tries + 1)); done
    fi
    is_up && break
    echo 'replace: the new version ended, going back' >&2
    put "$new.old"
    printf failed >"$outcome"
    "$app" "$@" >/dev/null 2>&1 &
    exit 1
  fi
  sleep 0.1
done
