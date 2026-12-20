"""HTML & inline SVG Bento dashboard builders for rekovMD Gradio UI."""

from __future__ import annotations

import html
import math
from typing import Any, Dict, List


def _safe_float(val: Any) -> float:
    """Convert raw CSV/JSON fee values to float without raising on malformed strings."""
    try:
        return float(val or 0)
    except (TypeError, ValueError):
        return 0.0


def get_initials(name: str) -> str:
    """Extract clean two-letter initials after stripping parentheticals and Dr. prefixes."""
    raw = str(name or "").strip()
    while "(" in raw and ")" in raw:
        start = raw.find("(")
        end = raw.find(")", start)
        if end == -1:
            break
        raw = (raw[:start] + " " + raw[end + 1 :]).strip()
    parts = [p for p in raw.split() if p.lower() not in ("dr", "dr.")]
    if not parts:
        return "MD"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return f"{parts[0][0]}{parts[-1][0]}".upper()


def compute_ticket_metrics(tickets: List[Dict[str, Any]], sync_status: Dict[str, Any]) -> Dict[str, Any]:
    """Compute real KPI counts, flow buckets, sparkline points, and breakdown segments."""
    safe = list(tickets or [])
    total_tickets = max(len(safe), int(sync_status.get("total_tickets") or 0))
    active_count = 0
    completed_count = 0
    skipped_count = 0
    total_fee = 0.0
    local_synced = 0
    dept_map: Dict[str, Dict[str, Any]] = {}

    for t in safe:
        status = str(t.get("status") or "WAITING").upper()
        is_skip = status in ("SKIPPED", "REJECTED", "FAILED", "CANCELLED")
        is_done = status in ("COMPLETED", "SUCCESS")
        if is_skip:
            skipped_count += 1
        elif is_done:
            completed_count += 1
        else:
            active_count += 1

        total_fee += _safe_float(t.get("total_fee"))
        if t.get("synced"):
            local_synced += 1

        dept = str(t.get("department_name") or "General Medicine").strip() or "General Medicine"
        key = dept.lower()
        row = dept_map.setdefault(key, {"full": dept, "active": 0, "done": 0, "skipped": 0})
        if is_skip:
            row["skipped"] += 1
        elif is_done:
            row["done"] += 1
        else:
            row["active"] += 1

    synced_count = max(int(sync_status.get("synced_count") or local_synced), local_synced)
    sync_pct = min(100, round((synced_count / total_tickets) * 100)) if total_tickets > 0 else 100
    active_rate = round(((len(safe) - skipped_count) / len(safe)) * 100) if safe else 100

    dept_entries = sorted(
        dept_map.values(),
        key=lambda d: d["active"] + d["done"] + d["skipped"],
        reverse=True,
    )

    if len(dept_entries) >= 3:
        buckets = [
            {
                "label": d["full"][:7],
                "full": d["full"],
                "primary": d["active"] + d["done"],
                "secondary": d["skipped"],
                "tip1": f"Active: {d['active']} · Done: {d['done']}",
                "tip2": f"Skipped: {d['skipped']}",
            }
            for d in dept_entries[:7]
        ]
    else:
        statuses = [
            ("Wait", "Waiting", sum(1 for t in safe if str(t.get("status") or "").upper() == "WAITING"), 0),
            ("Call", "Now Calling", sum(1 for t in safe if str(t.get("status") or "").upper() == "NOW_CALLING"), 0),
            ("Consult", "In Consultation", sum(1 for t in safe if str(t.get("status") or "").upper() == "IN_CONSULTATION"), 0),
            ("Done", "Completed", completed_count, 0),
            ("Skip", "Skipped/Failed", 0, skipped_count),
            ("Synced", "Cloud Synced", local_synced, max(0, len(safe) - local_synced)),
        ]
        buckets = [
            {
                "label": k,
                "full": full,
                "primary": p,
                "secondary": s,
                "tip1": f"Count: {p}",
                "tip2": f"Other/Pending: {s}",
            }
            for k, full, p, s in statuses
        ]

    mini_bars = [max(1, b["primary"] + b["secondary"]) for b in buckets[:5]]
    while len(mini_bars) < 5:
        mini_bars.append(1)

    if len(safe) >= 2:
        slices = min(6, len(safe))
        step = len(safe) / slices
        spark_pts = []
        for idx in range(slices):
            chunk = safe[int(idx * step) : int((idx + 1) * step)]
            spark_pts.append(sum(max(1, int(_safe_float(x.get("total_fee")) / 100) or 1) for x in chunk))
    else:
        spark_pts = [0, active_count, completed_count, total_tickets]

    seg_denom = max(1, len(safe))
    segments = [
        {
            "label": d["full"],
            "count": d["active"] + d["done"] + d["skipped"],
            "pct": round(((d["active"] + d["done"] + d["skipped"]) / seg_denom) * 100),
        }
        for d in dept_entries[:5]
    ]
    if not segments:
        segments = [{"label": "Queue Empty", "count": 0, "pct": 0}]

    return {
        "total_tickets": total_tickets,
        "active_count": active_count,
        "completed_count": completed_count,
        "skipped_count": skipped_count,
        "synced_count": synced_count,
        "sync_pct": sync_pct,
        "active_rate": active_rate,
        "total_fee": total_fee,
        "mini_bars": mini_bars,
        "spark_pts": spark_pts,
        "buckets": buckets,
        "segments": segments,
    }


def _render_sparkline_svg(points: List[int]) -> str:
    pts = points if len(points) >= 2 else [0, 1, 1, 2]
    lo = min(pts)
    hi = max(lo + 1, max(pts))
    coords = []
    for idx, val in enumerate(pts):
        x = (idx / max(1, len(pts) - 1)) * 104 + 6
        y = 40 - ((val - lo) / (hi - lo)) * 30
        coords.append((round(x, 1), round(y, 1)))
    poly = " ".join(f"{x},{y}" for x, y in coords)
    lx, ly = coords[-1]
    return (
        '<svg viewBox="0 0 116 48" width="110" height="44" aria-hidden="true">'
        f'<polyline fill="none" stroke="#198043" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="{poly}" />'
        f'<circle cx="{lx}" cy="{ly}" r="3.4" fill="#6EE7B7" />'
        "</svg>"
    )


def _render_donut_svg(pct: int) -> str:
    clamped = max(0, min(100, int(pct)))
    r = 19
    circ = 2 * math.pi * r
    dash = (clamped / 100) * circ
    return (
        '<svg viewBox="0 0 50 50" width="48" height="48" aria-hidden="true">'
        '<circle cx="25" cy="25" r="19" fill="none" stroke="#132018" stroke-width="5.5" />'
        f'<circle cx="25" cy="25" r="19" fill="none" stroke="#198043" stroke-width="5.5" '
        f'stroke-dasharray="{dash:.1f} {circ:.1f}" stroke-linecap="round" transform="rotate(-90 25 25)" />'
        f'<text x="25" y="29" text-anchor="middle" fill="#EDF4EF" font-size="10.5" font-weight="600" '
        f'font-family="Roboto Mono, monospace">{clamped}%</text>'
        "</svg>"
    )


def _render_gauge_svg(pct: int) -> str:
    clamped = max(0, min(100, int(pct)))
    r = 66
    arc_len = math.pi * r
    fill_len = (clamped / 100) * arc_len
    return (
        '<svg viewBox="0 0 160 94" width="176" height="98" aria-hidden="true">'
        '<path d="M 14 82 A 66 66 0 0 1 146 82" fill="none" stroke="#132018" stroke-width="13" stroke-linecap="round" />'
        f'<path d="M 14 82 A 66 66 0 0 1 146 82" fill="none" stroke="#146C38" stroke-width="13" '
        f'stroke-linecap="round" stroke-dasharray="{fill_len:.1f} {arc_len:.1f}" />'
        f'<text x="80" y="64" text-anchor="middle" fill="#EDF4EF" font-size="20" font-weight="700" '
        f'font-family="Roboto Mono, monospace">{clamped}%</text>'
        '<text x="80" y="79" text-anchor="middle" fill="#879D8F" font-size="9.5" font-family="Roboto, sans-serif">'
        "Pure-CSV synced</text></svg>"
    )


def render_topbar_html(role: str, title: str, subtitle: str, sync_status: Dict[str, Any]) -> str:
    """Render crisp monochrome Obsidian + Dark Green header strip."""
    online = bool(sync_status.get("supabase_connected"))
    total_t = int(sync_status.get("total_tickets") or 0)
    backups = int(sync_status.get("offline_backups_count") or 0)
    status_pill = (
        '<span class="rmd-gr-pill">Cloud Online</span>'
        if online
        else '<span class="rmd-gr-pill-muted">Offline CSV Mode</span>'
    )
    return (
        '<div class="rmd-gr-topbar">'
        f'<div class="rmd-gr-brand">'
        f'<span style="display:inline-flex;width:28px;height:28px;align-items:center;justify-content:center;'
        f'border-radius:8px;background:#0B2617;border:1px solid #198043;color:#6EE7B7;">MD</span>'
        f'<div><div>{html.escape(title)}</div>'
        f'<div style="font-size:11.5px;font-weight:400;color:#879D8F;font-family:Roboto Mono,monospace;">'
        f'{html.escape(role.lower())} · {html.escape(subtitle)}</div></div></div>'
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">'
        f'{status_pill}'
        f'<span class="rmd-gr-pill-muted">{total_t} Tickets · {backups} CSV</span>'
        '</div></div>'
    )


def render_bento_dashboard_html(
    *,
    role: str,
    holder_name: str,
    holder_id: str,
    status_tag: str,
    meta_right: str,
    tickets: List[Dict[str, Any]],
    sync_status: Dict[str, Any],
    headline_left_title: str,
    left_kpi_title: str,
    left_kpi_val: str,
    quick_avatars: List[Dict[str, str]] | None = None,
    recent_rows: List[Dict[str, Any]] | None = None,
) -> str:
    """Render Dark Forest Green Bento KPI row, Flow Analytics, Identity card, Arc Gauge & Activity feed."""
    m = compute_ticket_metrics(tickets, sync_status)
    max_mini = max(1, *m["mini_bars"])
    mini_bars_html = "".join(
        f'<div style="width:9px;height:{max(22, round((v / max_mini) * 44))}px;border-radius:4px;'
        f'background:{"#6EE7B7" if i == 4 else "#198043"};"></div>'
        for i, v in enumerate(m["mini_bars"])
    )

    max_bucket = max(1, *(b["primary"] + b["secondary"] for b in m["buckets"]))
    bars_html = "".join(
        f'<div class="rmd-gr-bar-col">'
        f'<div class="rmd-gr-tooltip"><strong style="color:#EDF4EF;">{html.escape(b["full"])}</strong><br/>'
        f'<span style="color:#6EE7B7;">{html.escape(b["tip1"])}</span><br/>'
        f'<span style="color:#879D8F;">{html.escape(b["tip2"])}</span></div>'
        f'<div class="rmd-gr-track"><div class="rmd-gr-fill" style="height:{8 if (b["primary"]+b["secondary"])==0 else max(16, round(((b["primary"]+b["secondary"])/max_bucket)*100))}%;"></div></div>'
        f'<span style="font-size:10px;color:#879D8F;font-family:Roboto Mono,monospace;">{html.escape(b["label"])}</span>'
        f'</div>'
        for b in m["buckets"]
    )

    seg_bars_html = "".join(
        f'<div style="height:10px;flex:{max(1, s["pct"])};background:{"#6EE7B7" if idx==0 else "#198043" if idx%2==1 else "#146C38"};border-radius:4px;"></div>'
        for idx, s in enumerate(m["segments"])
    )
    seg_rows_html = "".join(
        f'<div style="display:flex;justify-content:space-between;font-size:12px;gap:8px;">'
        f'<span style="color:#EDF4EF;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">{html.escape(s["label"])}</span>'
        f'<span style="color:#879D8F;font-family:Roboto Mono,monospace;flex-shrink:0;">{s["count"]} ({s["pct"]}%)</span></div>'
        for s in m["segments"]
    )

    avatars_html = ""
    if quick_avatars:
        chips = "".join(
            f'<div style="display:flex;flex-direction:column;align-items:center;gap:4px;min-width:44px;">'
            f'<span style="width:34px;height:34px;border-radius:50%;background:#0B2617;border:1px solid #198043;'
            f'color:#6EE7B7;font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;'
            f'font-family:Roboto Mono,monospace;">{html.escape(av.get("initials") or "MD")}</span>'
            f'<span style="font-size:10px;color:#879D8F;max-width:46px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'
            f'{html.escape(av.get("label") or "")}</span></div>'
            for av in quick_avatars[:6]
        )
        avatars_html = f'<div style="margin-top:8px;"><div style="font-size:11px;color:#879D8F;margin-bottom:6px;">QUICK ROSTER</div><div style="display:flex;gap:8px;overflow-x:auto;">{chips}</div></div>'

    activity_rows = recent_rows if recent_rows is not None else tickets[:5]
    if activity_rows:
        act_items_html = "".join(
            f'<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;'
            f'border-radius:10px;background:#0E1712;border:1px solid #18281E;gap:10px;">'
            f'<div style="display:flex;align-items:center;gap:8px;min-width:0;">'
            f'<span style="width:26px;height:26px;border-radius:50%;background:#0B2617;border:1px solid #198043;'
            f'color:#6EE7B7;font-size:10px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;">'
            f'{html.escape(get_initials(str(t.get("patient_name") or "PT")))}</span>'
            f'<div style="min-width:0;"><div style="font-size:12.5px;font-weight:500;color:#EDF4EF;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'
            f'{html.escape(str(t.get("patient_name") or "Patient"))}</div>'
            f'<div style="font-size:10.5px;color:#879D8F;font-family:Roboto Mono,monospace;">'
            f'{html.escape(str(t.get("token_number") or ""))} · {html.escape(str(t.get("status") or ""))}</div></div></div>'
            f'<span style="font-family:Roboto Mono,monospace;font-size:12px;color:#6EE7B7;flex-shrink:0;">'
            f'₹{_safe_float(t.get("total_fee")):.0f}</span></div>'
            for t in activity_rows[:5]
        )
    else:
        act_items_html = '<div style="color:#879D8F;font-size:12.5px;padding:10px 4px;">No active tickets queued right now.</div>'

    return f"""
<div class="rmd-gr-bento">
  <div class="rmd-gr-col">
    <div class="rmd-gr-kpi-3">
      <div class="rmd-gr-card" style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px;">
        <div>
          <div style="font-size:11.5px;color:#879D8F;font-weight:500;">{html.escape(left_kpi_title)}</div>
          <div style="font-size:22px;font-weight:700;color:#EDF4EF;margin:4px 0;">{html.escape(left_kpi_val)}</div>
          <span class="rmd-gr-pill">{m['completed_count']} completed</span>
        </div>
        <div style="display:flex;align-items:flex-end;gap:4px;">{mini_bars_html}</div>
      </div>

      <div class="rmd-gr-card" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <div>
          <div style="font-size:11.5px;color:#879D8F;font-weight:500;">Queue Active Rate</div>
          <div style="font-size:22px;font-weight:700;color:#EDF4EF;margin:4px 0;">{m['total_tickets']}</div>
          <span class="rmd-gr-pill">{m['sync_pct']}% synced</span>
        </div>
        {_render_donut_svg(m['active_rate'])}
      </div>

      <div class="rmd-gr-card" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <div>
          <div style="font-size:11.5px;color:#879D8F;font-weight:500;">Billed Fees</div>
          <div style="font-size:22px;font-weight:700;color:#EDF4EF;margin:4px 0;">₹{m['total_fee']:.0f}</div>
          <span class="rmd-gr-pill">{m['active_count']} active</span>
        </div>
        {_render_sparkline_svg(m['spark_pts'])}
      </div>
    </div>

    <div class="rmd-gr-card rmd-gr-flow-split">
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
          <div>
            <div style="font-size:12px;color:#879D8F;">{html.escape(headline_left_title)}</div>
            <div style="font-size:22px;font-weight:700;color:#EDF4EF;">{m['total_tickets']} <span style="font-size:12px;font-weight:400;color:#879D8F;">tickets tracked</span></div>
          </div>
          <span class="rmd-gr-pill">Hover bars for detail</span>
        </div>
        <div class="rmd-gr-bars" style="grid-template-columns:repeat({len(m['buckets'])}, minmax(0, 1fr));">{bars_html}</div>
      </div>

      <div style="display:flex;flex-direction:column;justify-content:space-between;border-left:1px solid #18281E;padding-left:12px;gap:8px;">
        <div><div style="font-size:11px;color:#879D8F;">Active Queue</div><div style="font-size:18px;font-weight:700;color:#EDF4EF;">{m['active_count']}</div></div>
        <div><div style="font-size:11px;color:#879D8F;">Synced CSV</div><div style="font-size:18px;font-weight:700;color:#6EE7B7;">{m['synced_count']}/{m['total_tickets']}</div></div>
        <div><div style="font-size:11px;color:#879D8F;">Total Billed</div><div style="font-size:18px;font-weight:700;color:#EDF4EF;">₹{m['total_fee']:.0f}</div></div>
      </div>
    </div>

    <div class="rmd-gr-kpi-2">
      <div class="rmd-gr-card" style="display:flex;flex-direction:column;align-items:center;gap:4px;">
        <div style="width:100%;display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:13px;font-weight:600;color:#EDF4EF;">Sync &amp; Desk Health</span>
          <span class="rmd-gr-pill-muted">{html.escape(role)}</span>
        </div>
        {_render_gauge_svg(m['sync_pct'])}
        <div style="font-size:11px;color:#879D8F;text-align:center;">Pure-CSV snapshot replication coverage</div>
      </div>

      <div class="rmd-gr-card" style="display:flex;flex-direction:column;gap:8px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:13px;font-weight:600;color:#EDF4EF;">Department Volume</span>
          <span style="font-size:12px;color:#6EE7B7;font-family:Roboto Mono,monospace;">{len(tickets or [])} visits</span>
        </div>
        <div style="display:flex;gap:4px;">{seg_bars_html}</div>
        <div style="display:flex;flex-direction:column;gap:5px;">{seg_rows_html}</div>
      </div>
    </div>
  </div>

  <div class="rmd-gr-col">
    <div class="rmd-gr-hero-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <span style="font-size:11px;letter-spacing:0.06em;text-transform:uppercase;color:#A7F3D0;">rekovMD · Active Session</span>
        <span class="rmd-gr-pill">{html.escape(status_tag)}</span>
      </div>
      <div>
        <div style="font-size:18px;font-weight:700;color:#ECFDF5;">{html.escape(holder_name)}</div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;font-family:Roboto Mono,monospace;font-size:12px;color:#D1FAE5;">
          <span>ID · {html.escape(holder_id)}</span>
          <span>{html.escape(meta_right)}</span>
        </div>
      </div>
      {avatars_html}
    </div>

    <div class="rmd-gr-card" style="flex:1;display:flex;flex-direction:column;gap:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span style="font-size:13px;font-weight:600;color:#EDF4EF;">Last Activity</span>
        <span class="rmd-gr-pill-muted">Live Feed</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;">{act_items_html}</div>
    </div>
  </div>
</div>
""".strip()
