"""Keepwood satellite worker (internal service, called only by the Go API).

Run: uvicorn app.main:app --host 127.0.0.1 --port 8791
"""
from datetime import date
import json
import queue
import threading

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app import analyze as analyzer
from app import stac_search

app = FastAPI(title="keepwood-worker", version="0.3.0")


class SearchRequest(BaseModel):
    aoi: dict
    start: str  # YYYY-MM-DD
    end: str


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/search")
def search(req: SearchRequest):
    try:
        aoi = stac_search.load_aoi(req.aoi)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"invalid aoi: {e}") from e
    found = stac_search.search_all(aoi, req.start, req.end)
    return {"stac_api": stac_search.STAC_URL, "items": found,
            "counts": {k: len(v) for k, v in found.items()}}


class AnalyzeRequest(BaseModel):
    aoi: dict
    start: date
    end: date
    parcel_id: str | None = None
    record_history: bool = True
    baseline_start: date | None = None
    baseline_end: date | None = None
    history_year: int | None = 2015


def _pack_result(r: dict) -> dict:
    b = r["bundle"]
    return {
        "bundle_canonical": analyzer.canonical(b).decode(),
        "bundle_sha256": r["bundle_sha256"],
        "status": b["status"],
        "reason": b["reason"],
        "overlay": r["overlay"],
    }


# Plain def: FastAPI runs it in a thread pool, so /health stays responsive during long analyses.
@app.post("/analyze")
def analyze(req: AnalyzeRequest):
    if req.end <= req.start:
        raise HTTPException(400, "end must be after start")
    if (req.end - req.start).days > 120:
        raise HTTPException(400, "period is limited to 120 days")
    try:
        r = analyzer.analyze(req.aoi, req.start, req.end, req.baseline_start, req.baseline_end,
                             req.history_year, req.parcel_id, record_history=req.record_history)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return _pack_result(r)


@app.post("/analyze/stream")
def analyze_stream(req: AnalyzeRequest):
    if req.end <= req.start:
        raise HTTPException(400, "end must be after start")
    if (req.end - req.start).days > 120:
        raise HTTPException(400, "period is limited to 120 days")
    q: queue.Queue = queue.Queue()

    def on_progress(stage: str, pct: int, message: str):
        q.put({"type": "progress", "stage": stage, "pct": pct, "message": message})

    def run():
        try:
            r = analyzer.analyze(
                req.aoi, req.start, req.end, req.baseline_start, req.baseline_end,
                req.history_year, req.parcel_id, record_history=req.record_history, on_progress=on_progress,
            )
            q.put({"type": "result", "data": _pack_result(r)})
        except Exception as e:  # noqa: BLE001
            q.put({"type": "error", "error": str(e)})
        finally:
            q.put(None)

    threading.Thread(target=run, daemon=True).start()

    def gen():
        while True:
            ev = q.get()
            if ev is None:
                break
            yield (json.dumps(ev, ensure_ascii=False) + "\n").encode("utf-8")

    return StreamingResponse(gen(), media_type="application/x-ndjson")
