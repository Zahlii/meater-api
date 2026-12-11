"""HTTP API for the forecast frontend; also serves the built frontend from frontend/dist.

Run with `uv run uvicorn meater_api.server:app --port 8600` from the repository root, where
.env, config.json and live/ are.
"""

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.staticfiles import StaticFiles

from meater_api.api import MEATERAPI, MeaterSettings
from meater_api.cooks import (
    CookReadings,
    CookStore,
    CookSummary,
    CookTrace,
    Forecast,
    ForecastRequest,
)
from meater_api.plans import Plan, PlanRequest, run_plan


@asynccontextmanager
async def run_lifespan(app: FastAPI) -> AsyncGenerator[None]:
    settings = MeaterSettings()
    app.state.store = CookStore(MEATERAPI(settings.email, settings.password))
    yield


app = FastAPI(title="MEATER forecast", lifespan=run_lifespan)


def get_store(request: Request) -> CookStore:
    return request.app.state.store


Store = Annotated[CookStore, Depends(get_store)]


def load_trace(cook_id: str, store: Store) -> CookTrace:
    try:
        return store.load_cook(cook_id)
    except KeyError:
        raise HTTPException(404, f"No cook {cook_id}") from None


Trace = Annotated[CookTrace, Depends(load_trace)]


@app.get("/api/cooks")
def list_cooks(store: Store) -> list[CookSummary]:
    return store.list_cooks()


@app.get("/api/cooks/{cook_id}")
def get_cook(trace: Trace) -> CookReadings:
    return trace.get_readings()


@app.post("/api/cooks/{cook_id}/forecasts")
def create_forecast(trace: Trace, request: ForecastRequest, store: Store) -> Forecast:
    return trace.run_forecast(request, store.load_prior(request.weight_kg))


@app.post("/api/plans")
def create_plan(request: PlanRequest, store: Store) -> Plan:
    return run_plan(request, store.load_prior(request.weight_kg))


frontend = Path(__file__).parent.parent / "frontend" / "dist"
if frontend.exists():
    app.mount("/", StaticFiles(directory=frontend, html=True), name="frontend")
