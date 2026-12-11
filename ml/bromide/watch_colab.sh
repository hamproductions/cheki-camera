#!/bin/bash
session="$1"
out="$2"
limit="${3:-6600}"
export DO_NOT_TRACK=1
colab=(timeout 120 "$HOME/.local/bin/colab" --auth adc)
mkdir -p "$out"
end=$((SECONDS + limit))
while [ $SECONDS -lt $end ]; do
  listing="$("${colab[@]}" ls -s "$session" /content/bromide/out < /dev/null 2>&1)"
  for file in runs/pose/weights/last.pt runs/pose/results.csv train.log; do
    "${colab[@]}" download -s "$session" "/content/bromide/$file" "$out/$(basename "$file")" < /dev/null > /dev/null 2>&1
  done
  echo "$(date +%H:%M:%S) $(tail -n 1 "$out/results.csv" 2>/dev/null | cut -d, -f1,11,15) $(tr '\r' '\n' < "$out/train.log" 2>/dev/null | grep -E '^\[|^synth' | tail -n 1 | cut -c1-120)"
  if grep -q FAILED <<< "$listing"; then echo FAILED; exit 2; fi
  if grep -q DONE <<< "$listing"; then echo DONE; exit 0; fi
  timeout 300 "$HOME/.local/bin/colab" --auth adc exec -s "$session" -f "$(dirname "$0")/keepalive.py" --timeout 60 < /dev/null > /dev/null 2>&1 || { echo "KEEPALIVE FAILED"; "${colab[@]}" sessions < /dev/null | grep -q "$session" || { echo GONE; exit 3; }; }
done
echo TIMEOUT
exit 1
