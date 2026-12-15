#!/bin/bash
# RugGuard bot supervisor: restart dist/bot.js if the process disappears.
# Bot died silently twice on 11 Dec 2026 (overnight ~5.7h, again evening).
# Stop: kill this script's PID; bot keeps running until killed separately.
cd /home/hatch/workspace/long-tail/rugguard-agent-src || exit 1
while true; do
  if ! pgrep -f "node --env-file=.env dist/bot.js" > /dev/null; then
    echo "$(date -Is) bot not running, restarting" >> supervisor.log
    setsid nohup node --env-file=.env dist/bot.js >> bot.log 2>&1 < /dev/null &
    sleep 5
  fi
  sleep 60
done
