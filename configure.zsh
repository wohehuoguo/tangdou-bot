#!/bin/zsh
set -eu
umask 077

project_dir=${0:A:h}
runtime_dir="$project_dir/.runtime"
if [[ -s "$runtime_dir/devbox-target" ]]; then
  deployment_target=$(<"$runtime_dir/devbox-target")
  if [[ ${1-} == --jx3 ]]; then
    exec ssh -6 -t -o StrictHostKeyChecking=yes "$deployment_target" 'bash "$HOME/.local/share/tangdou-jx3/configure.sh" --jx3'
  fi
  exec ssh -6 -t -o StrictHostKeyChecking=yes "$deployment_target" 'bash "$HOME/.local/share/tangdou-jx3/configure.sh"'
fi
mkdir -p "$runtime_dir"
chmod 700 "$runtime_dir"
qq_settings_saved=0

save_credential() {
  local key=$1 label=$2 value temporary_file
  print -n -- "$label（输入不会显示，回车跳过）：" >&2
  IFS= read -rs value
  print >&2
  if [[ -z $value ]]; then
    return
  fi
  temporary_file=$(mktemp "$runtime_dir/credential.XXXXXXXX")
  print -r -- "$value" > "$temporary_file"
  mv -f -- "$temporary_file" "$runtime_dir/$key"
  if [[ $key == QQBOT_APP_SECRET || $key == QQBOT_APP_ID ]]; then
    qq_settings_saved=1
  fi
  print -- "$label 已保存。"
}

if [[ ${1-} != --jx3 ]]; then
  save_credential QQBOT_APP_SECRET "糖豆包 AppSecret"
  save_credential QQBOT_APP_ID "糖豆包 AppID"
fi
save_credential JX3API_TOKEN "JX3API Token（在线、招募 LV.1，属性、装备、名片 LV.2）"
save_credential JX3API_TICKET "推栏 Ticket"

app_id=${QQBOT_APP_ID:-}
if [[ -z $app_id && -s "$runtime_dir/QQBOT_APP_ID" ]]; then
  app_id=$(<"$runtime_dir/QQBOT_APP_ID")
fi
if (( qq_settings_saved )) && [[ -n $app_id ]]; then
  service="gui/$UID/com.codex.tangdou-jx3.$app_id"
  if launchctl print "$service" >/dev/null 2>&1; then
    launchctl kickstart -k "$service"
  fi
fi
