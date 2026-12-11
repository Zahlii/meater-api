"""Cooks as even-grid temperature series, and core-temperature forecasts for them.

Finished cooks come from the MEATER Cloud. A running cook comes from live/<cook id>.csv, which
log.py appends to, because the public API's /v1/devices returns only its current reading.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
from cachetools import TTLCache, cached
from cachetools.keys import methodkey
from pydantic import BaseModel, PositiveFloat

from meater_api.api import MEATERAPI
from meater_api.meater_model import Cook, temp
from meater_api.thermal import (
    BOILING_POINT,
    ParamBelief,
    Projection,
    SphereHeatModel,
    get_band,
    get_ready_range,
)

# The MEATER data has no weight. Finished cooks, all turkeys so far, are taken as 5.75 kg, the
# middle of the 5.5-6 kg they usually weigh.
FINISHED_COOK_KG = 5.75

LIVE_FOLDER = Path("live")
"""Where log.py writes running cooks and the app reads them, relative to the repository root."""


class CookSummary(BaseModel):
    """One entry of the cook list."""

    id: str
    cut: str | None
    """MEATER's cut, e.g. whole_turkey; None for live cooks, whose readings do not carry it."""
    name: str | None
    """The cook's name in the MEATER app; only live cooks have one."""
    started_at: datetime
    ended_at: datetime
    """Time of the last reading."""
    target: float
    is_live: bool


class CookReadings(CookSummary):
    """A cook's readings on an even time grid, °C."""

    times: list[datetime]
    ambient: list[float]
    internal: list[float]
    meater_ready: list[datetime | None] | None
    """MEATER's own ready estimate at each time; only for cooks logged by log.py."""
    assumed_weight_kg: float | None
    """Weight to forecast a finished cook with until the user enters one; None for live cooks,
    whose weight the user must enter."""


class ScheduleStep(BaseModel):
    """From ``at`` on, the oven air is ``celsius`` until the next step."""

    at: datetime
    celsius: float


class ForecastRequest(BaseModel):
    simulate_from: datetime
    schedule: list[ScheduleStep] | None
    """Oven air after ``simulate_from``; None replays the measured air (a backtest)."""
    hours: float
    target: float
    weight_kg: PositiveFloat
    """Weight of the roast; sets the model's soak time before the readings can."""


class Forecast(Projection):
    """Model fit up to ``simulate_from`` and the core forecast after it."""

    fit_times: list[datetime]
    fit_core: list[float]
    times: list[datetime]
    air: list[float]
    core: list[float]
    """Core forecast of the best-fit parameters."""
    ready_at: datetime | None
    ready_range: tuple[datetime | None, datetime | None]
    """When 10 % and 90 % of the drawn forecasts reach the target; None if not within ``hours``."""
    actual_ready_at: datetime | None
    """When the measured core reached the target after ``simulate_from``; backtests only."""
    meater_ready_at: datetime | None


@dataclass(frozen=True)
class CookTrace:
    """Readings of one cook on an even time grid, as the model needs them."""

    summary: CookSummary
    readings: pd.DataFrame
    """Columns ambient and internal in °C, for live cooks also remaining (MEATER's estimate, s)."""
    dt_hours: float
    """Grid spacing."""

    @classmethod
    def from_cloud(cls, cook: Cook) -> "CookTrace":
        readings = cook.history_df()
        summary = CookSummary(
            id=cook.id,
            cut=cook.raw.setup.cut.name_long,
            name=None,
            started_at=cook.startedAt,
            ended_at=readings.index[-1],
            target=temp(cook.raw.setup.targetInternalTemperature),
            is_live=False,
        )
        return cls(summary, readings, cook.raw.history.interval / 3600)

    @classmethod
    def from_live_csv(cls, path: Path) -> "CookTrace":
        raw = pd.read_csv(path, parse_dates=["time"]).set_index("time").sort_index()
        # log.py polls with jitter; the model needs an even grid.
        readings = raw[["ambient", "internal", "remaining"]].resample("1min").mean().interpolate()
        summary = CookSummary(
            id=path.stem,
            cut=None,
            name=str(raw["name"].iloc[-1]),
            started_at=raw.index[0],
            ended_at=raw.index[-1],
            target=float(raw["target"].iloc[-1]),
            is_live=True,
        )
        return cls(summary, readings, 1 / 60)

    @property
    def times(self) -> pd.DatetimeIndex:
        return pd.DatetimeIndex(self.readings.index)

    def get_readings(self) -> CookReadings:
        meater_ready = None
        if "remaining" in self.readings:
            remaining = self.readings["remaining"]
            ready = (self.times + pd.to_timedelta(remaining, unit="s")).to_series()
            meater_ready = ready.where(remaining.to_numpy() > 0, None).tolist()
        return CookReadings(
            **self.summary.model_dump(),
            times=list(self.times),
            ambient=self.readings["ambient"].round(2).tolist(),
            internal=self.readings["internal"].round(2).tolist(),
            meater_ready=meater_ready,
            assumed_weight_kg=None if self.summary.is_live else FINISHED_COOK_KG,
        )

    def run_full_fit(self, prior: ParamBelief) -> ParamBelief:
        """Fit the model to all readings."""
        return ParamBelief.run_fit(
            self.readings["ambient"].to_numpy(),
            self.readings["internal"].to_numpy(),
            self.dt_hours,
            prior,
        )

    def run_forecast(self, request: ForecastRequest, prior: ParamBelief) -> Forecast:
        """Fit the model to the readings up to ``simulate_from`` and continue it for ``hours``."""
        times, dt = self.times, self.dt_hours
        k0 = min(
            int(np.searchsorted(times.to_numpy(), np.datetime64(request.simulate_from))),
            len(times) - 1,
        )
        air = self.readings["ambient"].to_numpy()
        core = self.readings["internal"].to_numpy()
        belief = ParamBelief.run_fit(air[: k0 + 1], core[: k0 + 1], dt, prior)
        start = SphereHeatModel.get_start(core[0])

        steps = round(request.hours / dt) + 1
        grid = pd.date_range(times[k0], periods=steps, freq=pd.Timedelta(hours=dt))
        if request.schedule is None:
            measured = air[k0 : k0 + steps]
            future_air = np.r_[measured, np.full(steps - len(measured), measured[-1])]
        else:
            future_air = np.full(steps, air[k0])
            for step in sorted(request.schedule, key=lambda s: s.at):
                future_air[grid >= step.at] = step.celsius

        def run_states(model: SphereHeatModel) -> tuple[np.ndarray, np.ndarray]:
            """States up to ``simulate_from``, and after it from the measured reading there:
            the simulated profile is shifted evenly so the probe reads what it measured."""
            history = model.run(air[: k0 + 1], dt, start)
            now = history[-1].copy()
            shells = now[: model.CELLS]
            offset = core[k0] - model.get_probe_readings(now)
            shells[:] = np.minimum(shells + offset, BOILING_POINT)
            return history, model.run(future_air, dt, now)

        best = SphereHeatModel(belief.params)
        history, future = run_states(best)
        forecast = best.get_probe_readings(future)
        samples = belief.run_samples(lambda model: model.get_probe_readings(run_states(model)[1]))
        core_low, core_high = get_band(samples)
        ready_low, ready_high = get_ready_range(samples, request.target)

        reached = np.flatnonzero(forecast >= request.target)
        actual = np.flatnonzero(core[k0:] >= request.target) if request.schedule is None else []
        remaining = self.readings["remaining"].iloc[k0] if "remaining" in self.readings else 0
        return Forecast(
            fit_times=list(times[: k0 + 1]),
            fit_core=best.get_probe_readings(history).round(2).tolist(),
            times=list(grid),
            air=future_air.round(2).tolist(),
            core=forecast.round(2).tolist(),
            core_low=core_low.round(2).tolist(),
            core_high=core_high.round(2).tolist(),
            ready_at=grid[reached[0]] if len(reached) else None,
            ready_range=(
                grid[ready_low] if ready_low is not None else None,
                grid[ready_high] if ready_high is not None else None,
            ),
            actual_ready_at=times[k0 + actual[0]] if len(actual) else None,
            dryness=best.get_dryness(np.r_[history, future[1 : reached[0] + 1]], request.weight_kg)
            if len(reached)
            else None,
            meater_ready_at=times[k0] + pd.Timedelta(seconds=remaining) if remaining > 0 else None,
            estimates=prior.list_estimates(belief),
            prior_cooks=prior.learned_from_cooks,
        )


class CookStore:
    """Finds roasts in the MEATER Cloud and in ``LIVE_FOLDER``.

    Cloud cooks shorter than 2 h (steaks, fillets) are left out: the model is calibrated on roasts.
    """

    def __init__(self, client: MEATERAPI):
        self._client = client

    @cached(TTLCache(maxsize=1, ttl=600), key=methodkey)
    def _load_cloud_cooks(self) -> dict[str, CookTrace]:
        return {
            cook.id: CookTrace.from_cloud(cook)
            for cook in self._client.get_cooks()
            if cook.duration >= timedelta(hours=2)
        }

    @cached(TTLCache(maxsize=1, ttl=600), key=methodkey)
    def _list_turkey_fits(self) -> list[ParamBelief]:
        return [
            trace.run_full_fit(ParamBelief.from_default())
            for trace in self._load_cloud_cooks().values()
            if trace.summary.cut == "whole_turkey"
        ]

    def load_prior(self, weight_kg: float) -> ParamBelief:
        """Prior for a turkey of ``weight_kg`` from the full fits of all finished whole turkeys in
        the cloud, each taken as ``FINISHED_COOK_KG``; the default prior when there are none. The
        cook being backtested is among them, which flatters its backtest."""
        fits = self._list_turkey_fits()
        if not fits:
            return ParamBelief.from_default()
        return ParamBelief.from_cooks(fits, FINISHED_COOK_KG, weight_kg)

    @staticmethod
    def _list_live_paths() -> dict[str, Path]:
        return {path.stem: path for path in LIVE_FOLDER.glob("*.csv")}

    def list_cooks(self) -> list[CookSummary]:
        """Live cooks not yet in the cloud, then cloud cooks; newest first."""
        cloud = self._load_cloud_cooks()
        live = [
            CookTrace.from_live_csv(p).summary
            for i, p in self._list_live_paths().items()
            if i not in cloud
        ]
        return sorted(
            live + [c.summary for c in cloud.values()],
            key=lambda s: s.started_at,
            reverse=True,
        )

    def load_cook(self, cook_id: str) -> CookTrace:
        """:raise KeyError: no cook with this id in the cloud or the live folder."""
        cloud = self._load_cloud_cooks()
        if cook_id in cloud:
            return cloud[cook_id]
        return CookTrace.from_live_csv(self._list_live_paths()[cook_id])
