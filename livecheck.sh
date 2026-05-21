#!/bin/bash
# Check for live World Cup matches via football-data.org

if [ -z "$FOOTBALL_DATA_API_KEY" ]; then
  echo "FOOTBALL_DATA_API_KEY is not set in this shell."
  echo "Set it with: export FOOTBALL_DATA_API_KEY=your_key_here"
  exit 1
fi

curl -s -H "X-Auth-Token: $FOOTBALL_DATA_API_KEY" \
  "https://api.football-data.org/v4/competitions/WC/matches?status=LIVE" \
  | python3 -c "
import sys, json
d = json.load(sys.stdin)
m = d.get('matches')
if m is None:
    print('API error:', d); sys.exit()
if not m:
    print('No live matches right now.'); sys.exit()
for x in m:
    h, a = x['homeTeam']['name'], x['awayTeam']['name']
    ft = x['score']['fullTime']
    print(f\"{h} {ft['home']}-{ft['away']} {a}  [{x['status']}, {x.get('minute','?')}']\")
"
