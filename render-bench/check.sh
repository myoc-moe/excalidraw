#!/bin/sh
# types, a build, and a short run
cd "$(dirname "$0")/.." || exit 1
npx tsc & npx vite build --config render-bench/vite.config.mts --logLevel error 2>&1 | grep -v "Module level"
wait
exec timeout 170 node render-bench/run.mjs "$@"
