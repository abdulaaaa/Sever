#!/bin/bash
input=$(cat)
if [ "$(jq -r '.stop_hook_active' <<<"$input")" = "true" ]; then exit 0; fi
if ! just verify >/tmp/verify.log 2>&1; then
  echo "just verify failed. Fix it before finishing:" >&2
  tail -40 /tmp/verify.log >&2
  exit 2
fi
exit 0
