#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
exec ./eloquence.py web "$@"
