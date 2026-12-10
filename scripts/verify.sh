#!/bin/sh
# Full verification with Docker only (no Node or pnpm on the host):
#   1. build and start the stack (db -> migrate -> app -> simulator)
#   2. app: typecheck, unit tests, e2e suite against the running app
#   3. simulator: typecheck, unit tests
#   4. randomized end-to-end check: the simulator plays N races with failures injected
#      and compares every result with its own ground truth (exit 0 = all MATCH)
# The stack is left running; stop it with `docker compose down`.
# Env: APP_PORT (host port, default 3000), SIM_RACES (default 10, a positive integer),
#      SIM_CHAOS (default 2), SIM_SEED (default random, printed in the output).
set -eu
cd "$(dirname "$0")/.."

step() { printf '\n==> %s\n' "$1"; }

# The randomized check must end: SIM_RACES=0 would make the simulator run forever.
SIM_RACES="${SIM_RACES:-10}"
case "$SIM_RACES" in
  '' | *[!0-9]* | 0*)
    printf 'verify.sh: SIM_RACES must be a positive integer (got "%s")\n' "$SIM_RACES" >&2
    exit 2
    ;;
esac

step "1/4 build and start the stack"
docker compose up -d --build --wait

step "2/4 app: typecheck, unit tests, e2e"
docker compose run --rm --build app-tests

step "3/4 simulator: typecheck, unit tests"
docker compose run --rm --build simulator-tests

step "4/4 randomized check: ${SIM_RACES} races, chaos x${SIM_CHAOS:-2}"
# SIM_VERIFY=1 always: with SIM_VERIFY=0 from .env the step would compare nothing and pass. The
# simulator itself also exits 1 if a verified run made no result checks at all.
docker compose run --rm \
  -e SIM_RACES="${SIM_RACES}" -e SIM_VERIFY=1 -e SIM_TIME_SCALE=0 -e SIM_CHAOS="${SIM_CHAOS:-2}" \
  -e SIM_SEED="${SIM_SEED:-}" simulator

printf '\nAll checks passed. The stack is still running: http://localhost:%s\n' "${APP_PORT:-3000}"
