#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
label=com.local.stock-library.topic-close
domain=gui/$(id -u)
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
# launchd schedules in the Mac's local time. The worker also checks Shanghai time.
if [ "$(date +%z)" != "+0800" ]; then
  echo "请在中国标准时间的 Mac 上安装此任务" >&2
  exit 1
fi
python3 - "$plist" "$label" "$(command -v node)" <<'PY'
from pathlib import Path
import plistlib,sys
file,label,node=sys.argv[1:]
root=Path.cwd()
log=str(Path.home()/"Library"/"Logs"/(label+".log"))
task=dict(Label=label,WorkingDirectory=str(root),
          ProgramArguments=[node,str(root/"scripts"/"archive-topic-close.mjs")],
          RunAtLoad=True,
          StartCalendarInterval=[dict(Hour=15,Minute=m) for m in (0,5,15)],
          StandardOutPath=log,StandardErrorPath=log)
with open(file,"wb") as f: plistlib.dump(task,f)
PY
plutil -lint "$plist"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootout "$domain/$label"
fi
launchctl bootstrap "$domain" "$plist"
launchctl print "$domain/$label" | grep -E 'state =|program =|Hour|Minute'
