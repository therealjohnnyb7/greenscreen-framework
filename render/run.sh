#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
venv="${GS_VENV:-$here/.venv}"
[[ -x "$venv/bin/python" ]] || { echo "no Python environment in $venv: run $here/setup.sh or set GS_VENV" >&2; exit 1; }
site=$("$venv/bin/python" -c 'import site; print(site.getsitepackages()[0])')
for lib in "$site/nvidia/cublas/lib" "$site/nvidia/cudnn/lib"; do
  if [[ -d "$lib" ]]; then export LD_LIBRARY_PATH="$lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; fi
done
case "${1:-}" in
  doctor|similar|gesture) script="$1.py"; shift ;;
  test) shift; cd "$here"; exec "$venv/bin/python" -m unittest discover -p 'test_*.py' "$@" ;;
  *) script=worker.py ;;
esac
exec "$venv/bin/python" -u "$here/$script" "$@"
