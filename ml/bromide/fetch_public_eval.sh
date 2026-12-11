#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd)/data/public_eval"
mkdir -p "$root/images"
cp "$(dirname "$0")/public_eval_labels.json" "$root/labels.json"
files=(
  WLM_Tuscany_2025_table_with_prints_1.jpg
  WLM_Tuscany_2025_table_with_prints_2.jpg
  WLM_Tuscany_2025_table_with_prints_3.jpg
  Wiki_loves_monuments_2023_winners_postcards_on_exchange_table_at_Wikimania_2024_in_Katowice_by_Rina.sl_03.jpg
)
for i in "${!files[@]}"; do
  curl -fsSL --max-time 90 -A "local-research-script/1.0 (non-commercial evaluation)" -o "$root/images/commons$i.jpg" "https://commons.wikimedia.org/wiki/Special:FilePath/${files[$i]}?width=1280"
done
