#!/usr/bin/env bash
# Read-only coverage counts for the Milo audit (plan.md §4, §11).
# Usage: bash docs/audit-evidence/count.sh > docs/audit-evidence/counts.txt
# Changes nothing. Re-run after every implementation wave and compare.
set -euo pipefail
cd "$(dirname "$0")/../../milk_customer"

CTRL='<(Pressable|PressableScale|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback|Button|TextInput|Switch|Chip|BackButton)\b'
SCRL='<(FlatList|SectionList|ScrollView|Animated\.FlatList|Animated\.ScrollView|RefreshControl|WebView)\b'
OVLY='<(Modal|BottomSheet)\b|Alert\.alert|Share\.share'
GEST='Gesture\.[A-Z][a-z]+|<GestureDetector|PanResponder|onLongPress|swipeEnabled|pagingEnabled'
REG='useAgentTargets?\('

echo "== routes (find app -type f)"
find app -type f | sort
echo
echo "== global line counts (app + components)"
printf 'onPress|Pressable|Touchable lines: '; grep -rEn 'onPress|Pressable|Touchable' app components | wc -l
printf 'onPress= occurrences: '; grep -rEo 'onPress=' app components | wc -l
printf 'CTRL occurrences: '; grep -rEo "$CTRL" app components | wc -l
printf 'REG occurrences: '; grep -rEo "$REG" app components | wc -l
printf 'useAgentScroller call sites: '; grep -rEn 'useAgentScroller\(' app components | grep -v import | wc -l
printf 'Alert.alert / Share.share sites: '; grep -rEn 'Alert\.alert|Share\.share' app components | wc -l
echo
echo "== per file: CTRL SCRL OVLY GEST REG onPress= (files with any hit)"
for f in $(grep -rlE "$CTRL|$SCRL|$OVLY|$GEST|$REG" app components | sort); do
  c() { grep -Eo "$1" "$f" | wc -l | tr -d ' '; }
  printf '%-58s %3s %3s %3s %3s %3s %3s\n' "$f" "$(c "$CTRL")" "$(c "$SCRL")" "$(c "$OVLY")" "$(c "$GEST")" "$(c "$REG")" "$(c 'onPress=')"
done
echo
echo "== registered agent ids (static string ids only)"
grep -rhoE "useAgentTargets?\(\s*[^,]*'[a-z][a-z0-9.:_-]*" app components | grep -oE "'[a-z][a-z0-9.:_-]*" | tr -d "'" | sort -u
echo
echo "== sensitive registrations (kind: 'sensitive' or .save/.send ids)"
grep -rnE "kind: 'sensitive'|'[a-z0-9.-]+\.(save|send)'" app components | sed -E 's/^([^:]+:[0-9]+):.*/\1/' | sort -u
echo
echo "== coverage-guard tests (expect: none before Wave 1)"
grep -rlE 'agent-exempt|unregistered interactive|agent coverage' test || echo "none"
