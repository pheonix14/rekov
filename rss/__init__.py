"""
rss — Ranking & Scheduling System (RSS)
=======================================
Dedicated real-time queue ranking model and auto-calling scheduler:
- Scores waiting patients dynamically via RSSRankingModel
- Calls active Rank #1 patient up to 5 times with a 1.5-minute (90s) gap
- Automatically promotes Rank #2 -> #1, #3 -> #2, etc. if #1 does not arrive
- Broadcasts live updates via SSE for real-time Queue Board UI rendering
"""

from .ranking_model import RSSConfig, RSSRankingModel, rss_model
from .scheduler import RSSBroadcaster, RSSScheduler, rss_broadcaster, rss_scheduler, start_rss_scheduler

__all__ = [
    "RSSConfig",
    "RSSRankingModel",
    "RSSBroadcaster",
    "RSSScheduler",
    "rss_model",
    "rss_broadcaster",
    "rss_scheduler",
    "start_rss_scheduler",
]
