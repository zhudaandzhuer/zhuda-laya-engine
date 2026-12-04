#!/bin/zsh
# usage: bisect-one.sh <commit> ; builds in a temp worktree and runs the procedural check twice
S=<tmp>/8c3862b6-769e-4c82-9cc6-e816eeb8cd95/scratchpad
WT=$S/bisect-wt
REPO=<workspace>/engines/zhuda-laya-engine/.claude/worktrees/angry-varahamihira-a9083c
c=$1
if [ ! -d $WT ]; then git -C $REPO worktree add --detach $WT $c >/dev/null 2>&1; ln -s $REPO/node_modules $WT/node_modules; fi
git -C $WT checkout -q --detach $c || exit 9
cd $WT
npm run build > $S/bisect-$c-build.log 2>&1 || { echo "$c BUILD FAIL"; exit 1; }
for r in 1 2; do
  PROCEDURAL_EVIDENCE_DIR=$S/ev-$c-$r node scripts/verify-procedural-draw.mjs > $S/bisect-$c-$r.log 2>&1
  echo "$c run$r exit=$? $(grep -m1 -E 'PASS|AssertionError' $S/bisect-$c-$r.log)"
done
