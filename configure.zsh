#!/bin/zsh
set -eu

project_dir=${0:A:h}
local_entry="$project_dir/.runtime/configure-local"
if [[ -x $local_entry ]]; then
  exec "$local_entry" "$@"
fi

exec bash "$project_dir/configure.sh" "$@"
