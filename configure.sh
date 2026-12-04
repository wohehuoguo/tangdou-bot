#!/usr/bin/env bash
set -eu
umask 077

project_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
runtime_dir="$project_dir/.runtime"
install -d -m 700 "$runtime_dir"
qq_settings_saved=0

save_credential() {
  local key=$1 label=$2 value temporary_file
  printf '%s（输入不会显示，回车跳过）：' "$label" >&2
  IFS= read -rs value
  printf '\n' >&2
  if [[ -z $value ]]; then
    return
  fi
  temporary_file=$(mktemp "$runtime_dir/credential.XXXXXXXX")
  printf '%s\n' "$value" > "$temporary_file"
  mv -f -- "$temporary_file" "$runtime_dir/$key"
  if [[ $key == QQBOT_APP_SECRET || $key == QQBOT_APP_ID ]]; then
    qq_settings_saved=1
  fi
  printf '%s 已保存。\n' "$label"
}

if [[ ${1-} != --jx3 ]]; then
  save_credential QQBOT_APP_SECRET "糖豆包 AppSecret"
  save_credential QQBOT_APP_ID "糖豆包 AppID"
fi
save_credential JX3API_TOKEN "JX3API Token（在线、招募 LV.1，属性、装备、名片 LV.2）"
save_credential JX3API_TICKET "推栏 Ticket"

if (( qq_settings_saved )); then
  restart_hook="$runtime_dir/restart-service"
  if [[ -x $restart_hook ]]; then
    "$restart_hook"
  else
    printf '%s\n' '已保存 QQ 配置。若机器人正在运行，请重启后加载新配置。'
  fi
fi
