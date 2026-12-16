"""
rekov/scripts/sync_keys_to_supabase.py
======================================
Pushes all non-Supabase API keys & bot settings from local `.env`, `secret.txt`,
and `config.json` into Supabase `public.rekov_keys` so Render Secrets only need
`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, and `SUPABASE_KEY`.

Usage:
    python rekov/scripts/sync_keys_to_supabase.py
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
REKOV_DIR = SCRIPT_DIR.parent
ROOT_DIR = REKOV_DIR.parent

for p in (str(ROOT_DIR), str(REKOV_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from app.services.keys_vault import (  # noqa: E402
    MANAGED_KEY_META,
    bulk_upsert_keys_to_supabase,
    is_supabase_secret_name,
    parse_env_secrets_file,
)


def main() -> int:
    merged: dict[str, str] = {}

    for cfg_file in (ROOT_DIR / "config.json", REKOV_DIR / "config.json"):
        if cfg_file.is_file():
            try:
                data = json.loads(cfg_file.read_text(encoding="utf-8"))
                for k, v in data.items():
                    if isinstance(v, (str, int, float, bool)):
                        merged[k] = str(v)
                tg = data.get("telegram") or {}
                if isinstance(tg, dict):
                    if tg.get("bot_token"):
                        merged["TELEGRAM_BOT_TOKEN"] = str(tg["bot_token"])
                    if "enabled" in tg:
                        merged["TELEGRAM_ENABLED"] = str(tg["enabled"]).lower()
                    if tg.get("mode"):
                        merged["TELEGRAM_MODE"] = str(tg["mode"])
            except Exception:
                pass

    for env_path in (ROOT_DIR / ".env", REKOV_DIR / ".env", ROOT_DIR / "secret.txt"):
        merged.update(parse_env_secrets_file(env_path))

    for k, v in os.environ.items():
        if k in MANAGED_KEY_META or is_supabase_secret_name(k):
            merged[k] = v

    # Ensure Supabase creds are exported for client connection, never uploaded into rekov_keys
    for sb_k in ("SUPABASE_URL", "SUPABASE_SERVICE_KEY", "SUPABASE_KEY"):
        if merged.get(sb_k) and not os.environ.get(sb_k):
            os.environ[sb_k] = merged[sb_k]

    payload = {k: v for k, v in merged.items() if not is_supabase_secret_name(k) and k in MANAGED_KEY_META}
    count = bulk_upsert_keys_to_supabase(payload, skip_empty=True)
    print(f"[REKOV KEYS SYNC] Upserted {count} key(s) into public.rekov_keys.")
    return 0 if count >= 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
