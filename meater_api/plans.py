"""Plan a roast before it starts: when it is ready, how much it carries over while resting.

Without readings the sphere heat model runs on its prior (``CookStore.load_prior``). Oven steps are
given in hours after the start, so the frontend can place the plan at any start or serving time.
"""

from dataclasses import replace

import numpy as np
from pydantic import BaseModel, Field, PositiveFloat

from meater_api.thermal import ParamBelief, Projection, SphereHeatModel, get_band, get_ready_range


class PlanStep(BaseModel):
    """From ``after_hours`` after the start on, the oven air is ``celsius`` until the next step."""

    after_hours: float
    celsius: float


class PlanRequest(BaseModel):
    weight_kg: PositiveFloat
    start_core: float
    """Core temperature when the roast goes in, e.g. 5 °C from the fridge."""
    schedule: list[PlanStep] = Field(min_length=1)
    """Oven air; before the first step it is the first step's temperature."""
    target: float
    rest_minutes: float
    room_celsius: float
    rest_in_foil: bool


class Plan(Projection):
    """Oven phase until the core reaches the target, then the rest in room air."""

    hours: list[float]
    """Hours after the start of each point of ``air`` and ``core``."""
    air: list[float]
    core: list[float]
    """Core of the prior's mean parameters. ``core_low`` and ``core_high`` cover the oven phase
    only: the first points of ``hours`` up to ``ready_after_hours``, or all 24 h."""
    ready_after_hours: float | None
    """When the core reaches the target and the roast leaves the oven; None if not within 24 h."""
    ready_range_hours: tuple[float | None, float | None]
    """When 10 % and 90 % of the drawn parameter sets reach the target; None if not within 24 h."""
    rest_peak_core: float | None
    """Highest core temperature during the rest (carryover)."""
    serve_core: float | None


def run_plan(request: PlanRequest, prior: ParamBelief) -> Plan:
    """Simulate the oven on a 1-minute grid for up to 24 h, then the rest from the ready point."""
    dt = 1 / 60
    steps = sorted(request.schedule, key=lambda s: s.after_hours)
    grid = np.arange(0, 24 + dt, dt)
    oven_air = np.full(len(grid), steps[0].celsius)
    for step in steps:
        oven_air[grid >= step.after_hours] = step.celsius
    start = SphereHeatModel.get_start(request.start_core)

    model = SphereHeatModel(prior.params)
    states = model.run(oven_air, dt, start)
    core = model.get_probe_readings(states)
    samples = prior.run_samples(lambda m: m.get_probe_readings(m.run(oven_air, dt, start)))
    ready_low, ready_high = get_ready_range(samples, request.target)
    reached = np.flatnonzero(core >= request.target)
    ready_index = int(reached[0]) if len(reached) else len(grid) - 1
    core_low, core_high = get_band(samples[:, : ready_index + 1])

    # Without reaching the target there is no rest: an empty rest phase leaves the 24 h as they are.
    rest_minutes = request.rest_minutes if len(reached) else 0
    rest_air = np.full(round(rest_minutes / 60 / dt) + 1, request.room_celsius)
    # Foil stops evaporation and reflects the skin's radiation, which is about half of the heat
    # loss in still room air; both factors are physics estimates, not fitted.
    rest_model = (
        SphereHeatModel(replace(prior.params, biot=prior.params.biot / 2, evaporation=0))
        if request.rest_in_foil
        else model
    )
    rest_states = rest_model.run(rest_air, dt, states[ready_index])
    rest = rest_model.get_probe_readings(rest_states)
    return Plan(
        hours=np.r_[grid[: ready_index + 1], grid[ready_index] + np.arange(1, len(rest_air)) * dt]
        .round(4)
        .tolist(),
        air=np.r_[oven_air[: ready_index + 1], rest_air[1:]].tolist(),
        core=np.r_[core[: ready_index + 1], rest[1:]].round(2).tolist(),
        core_low=core_low.round(2).tolist(),
        core_high=core_high.round(2).tolist(),
        ready_after_hours=ready_index * dt if len(reached) else None,
        ready_range_hours=(
            ready_low * dt if ready_low is not None else None,
            ready_high * dt if ready_high is not None else None,
        ),
        rest_peak_core=round(float(rest.max()), 1) if len(reached) else None,
        serve_core=round(float(rest[-1]), 1) if len(reached) else None,
        dryness=model.get_dryness(
            np.r_[states[: ready_index + 1], rest_states[1:]], request.weight_kg
        )
        if len(reached)
        else None,
        estimates=prior.list_estimates(None),
        prior_cooks=prior.learned_from_cooks,
    )
