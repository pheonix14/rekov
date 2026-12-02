from fastapi import APIRouter
from fastapi.concurrency import run_in_threadpool
from app.services.sync_service import get_sync_status, run_sync_cycle

router = APIRouter(prefix="/sync", tags=["Supabase & Offline Sync"])


@router.get("/status")
async def sync_status():
    """Returns current Supabase connection status, synced record count, and consolidated CSV backups."""
    return await run_in_threadpool(get_sync_status)


@router.post("/trigger")
async def trigger_sync():
    """Forces an immediate bidirectional Supabase sync cycle and consolidated CSV backup refresh."""
    return await run_in_threadpool(run_sync_cycle)
