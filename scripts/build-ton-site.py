#!/usr/bin/env python3
"""Build the TON Site shell into /var/www/metaspace.app-ton.

The magic TON gateway serialises asset requests (about 30 s each), so a
multi-file app stalls in Telegram's TON Site browser even when the root HTML
arrives. The TON Site shell therefore keeps its assets on the HTTPS app via a
<base> tag and only the root document goes through ADNL. Run with sudo after an
app deploy.
"""
from pathlib import Path
import os
import shutil

REPO = Path(__file__).resolve().parents[1]
SRC = REPO / "app"
DST = Path("/var/www/metaspace.app-ton")
ASSET_BASE = "https://metaspace.bogatara.ru/"


def main() -> None:
    if DST.exists():
        shutil.rmtree(DST)
    shutil.copytree(SRC, DST)

    index = DST / "index.html"
    html = index.read_text(encoding="utf-8")
    anchor = '<meta charset="utf-8">'
    base_tag = f'<base href="{ASSET_BASE}">'
    if base_tag not in html:
        if anchor not in html:
            raise SystemExit("index.html: meta charset not found")
        html = html.replace(anchor, anchor + "\n" + base_tag, 1)

    # The catalog is cross-origin under <base>; skip this optional fetch so the
    # TON Site shell does not log a CORS error. Room credit/chats/voice do not
    # depend on it.
    html = html.replace(
        "  loadSpaceCatalog();\n",
        "  // TON Site shell: the catalog lives on the HTTPS origin.\n",
        1,
    )
    index.write_text(html, encoding="utf-8")

    for root, _dirs, files in os.walk(DST):
        os.chmod(root, 0o755)
        for name in files:
            os.chmod(os.path.join(root, name), 0o644)
    print(f"built {DST} with asset base {ASSET_BASE}")


if __name__ == "__main__":
    main()
