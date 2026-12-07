#!/bin/sh
# Builds nowrite (nowrite.c next to this file) into the folder given: the image's build stage and the worker's tests.
set -eu
out="${1:?usage: build.sh <out folder>}"
mkdir -p "$out"
${CC:-cc} -O2 -Wall -Wextra -Werror -o "$out/nowrite" "$(dirname "$0")/nowrite.c"
