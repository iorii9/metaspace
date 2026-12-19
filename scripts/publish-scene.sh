#!/usr/bin/env bash
# Publish the static scene to TON Storage and record its BagID in app/space.json.
set -euo pipefail

APP="${APP:-/home/iurii/metaspace/app}"
STORAGE_DB="${STORAGE_DB:-/home/iurii/.local/share/metaspace-storage}"
SCENE="${SCENE:-$STORAGE_DB/.scene}"
API="${STORAGE_API:-http://127.0.0.1:8796}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

# The scene bag carries only the runnable scene: index.html, assets, vendor and
# the TON Connect manifest. space.json is the external catalog with the BagID.
# The source directory starts with a dot on purpose: tonutils-storage then sets
# the bag's root directory name to empty, so index.html is at the bag root
# (required for "Host in TON Storage" TON Site resolution).
rm -rf "$SCENE"
mkdir -p "$SCENE"
cp -a "$APP/index.html" "$APP/assets" "$APP/vendor" "$APP/tonconnect-manifest.json" "$APP/tonconnect-manifest-fallback.json" "$SCENE/"

RESP=$(curl -fsS -X POST -H 'Content-Type: application/json' \
  -d "$(python3 -c 'import json,sys; print(json.dumps({"description":"Metaspace voice bubbles — scene","path":sys.argv[1]}))' "$SCENE")" \
  "$API/api/v1/create")
BAG=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["bag_id"])' <<<"$RESP")
echo "scene bag: $BAG"

python3 - "$REPO/app/space.json" "$BAG" "$STORAGE_DB/scene" "$REPO/deployments/ton-storage.json" <<'PY'
import json, sys, os, time
space_path, bag, scene_path, deploy_path = sys.argv[1:5]
with open(space_path) as f:
    data = json.load(f)
data["storage"] = {
    "provider": "tonstorage",
    "bag_id": bag,
    "scene": "index.html",
    "seeded_by": "bogatara (tonutils-storage)"
}
with open(space_path, "w") as f:
    json.dump(data, f, ensure_ascii=False, indent=2)
    f.write("\n")
os.makedirs(os.path.dirname(deploy_path), exist_ok=True)
with open(deploy_path, "w") as f:
    json.dump({
        "bag_id": bag,
        "description": "Metaspace voice bubbles — scene",
        "source_path": scene_path,
        "published_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "network": "mainnet"
    }, f, ensure_ascii=False, indent=2)
    f.write("\n")
PY
