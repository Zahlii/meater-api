"""Core-temperature model of a roast: radial heat conduction in a sphere, heated by the oven air.

The meat is a sphere of 20 concentric shells. Heat flows between neighbouring shells by
conduction and enters the outer shell from the air by convection. Water evaporating from the
surface cools it, the more the warmer the surface (the stall at low oven temperatures), and less
as the surface dries out; no shell gets hotter than water boils. Time is in hours, temperatures in
°C. Fitted on the measured air series, the model forecasts any other oven schedule.
"""

from collections.abc import Callable
from dataclasses import dataclass, fields
from typing import ClassVar, Literal

import numpy as np
from pydantic import BaseModel
from scipy.linalg import expm
from scipy.optimize import least_squares

BOILING_POINT = 100.0


def get_vapour_ratio(celsius: float) -> float:
    """Saturation vapour pressure of water at ``celsius`` relative to boiling (Magnus formula)."""
    return float(
        np.exp(
            17.27 * celsius / (celsius + 237.3) - 17.27 * BOILING_POINT / (BOILING_POINT + 237.3)
        )
    )


@dataclass(frozen=True)
class ThermalParams:
    """Parameters of one roast in the sphere model. The fields in their order make the parameter
    vector that fits and beliefs work on, with the fields in ``LOG_SCALED`` as their logarithm."""

    LOG_SCALED: ClassVar[frozenset[str]] = frozenset({"soak_hours", "biot", "water_budget"})

    soak_hours: float
    """Radius² / thermal diffusivity: the time scale of heat reaching the centre."""
    biot: float
    """Surface heat transfer relative to conduction inside the meat (Biot number)."""
    probe_depth: float
    """Radius of the probe's coldest sensor, 0 = centre, 1 = surface."""
    evaporation: float
    """°C of air temperature that evaporation takes off a wet surface at boiling point; less
    when cooler or drier."""
    water_budget: float
    """Evaporative cooling (°C·h) after which the surface is down to 1/e of its wetness: how
    long the skin keeps stalling the roast. Humidity in the oven air lowers ``evaporation`` by a
    steady factor: the oven vents, and its humidity settles within 10-30 minutes."""

    @classmethod
    def from_vector(cls, x: np.ndarray) -> "ThermalParams":
        return cls(
            *(
                float(np.exp(value)) if field.name in cls.LOG_SCALED else float(value)
                for field, value in zip(fields(cls), x, strict=True)
            )
        )


class SphereHeatModel:
    """Simulates and fits the temperature profile of a roast from the oven air temperature."""

    CELLS: ClassVar[int] = 20

    def __init__(self, params: ThermalParams):
        self.params = params
        n = self.CELLS
        faces = np.arange(n + 1) / n
        volume = (faces[1:] ** 3 - faces[:-1] ** 3) / 3
        conductance = faces[1:-1] ** 2 * n
        a = np.zeros((n, n))
        idx = np.arange(n - 1)
        a[idx, idx] -= conductance
        a[idx + 1, idx + 1] -= conductance
        a[idx, idx + 1] += conductance
        a[idx + 1, idx] += conductance
        a[-1, -1] -= params.biot
        b = np.zeros(n)
        b[-1] = params.biot
        self._mass_shares = volume * 3
        self._rate = a / volume[:, None] / params.soak_hours
        self._input = b / volume / params.soak_hours
        # Linear interpolation between the two shell centres around the probe depth.
        position = np.clip(params.probe_depth * n - 0.5, 0, n - 1)
        inner = min(int(position), n - 2)
        self._probe_weights = np.zeros(n)
        self._probe_weights[inner] = 1 - (position - inner)
        self._probe_weights[inner + 1] = position - inner
        self._steps: dict[float, tuple[np.ndarray, np.ndarray]] = {}

    def _get_step(self, dt_hours: float) -> tuple[np.ndarray, np.ndarray]:
        """Exact update over one step with constant air: profile' = state @ profile + gain * air."""
        if dt_hours not in self._steps:
            n = self.CELLS
            augmented = np.zeros((n + 1, n + 1))
            augmented[:n, :n] = self._rate
            augmented[:n, n] = self._input
            exp = expm(augmented * dt_hours)
            self._steps[dt_hours] = exp[:n, :n], exp[:n, n]
        return self._steps[dt_hours]

    @classmethod
    def get_start(cls, core: float) -> np.ndarray:
        """State of a roast going in: every shell at ``core``, the surface wet."""
        return np.r_[np.full(cls.CELLS, core), 0.0]

    def run(self, air: np.ndarray, dt_hours: float, start: np.ndarray) -> np.ndarray:
        """Simulate the state on an even time grid.

        A state is the temperature of each shell, then the evaporative cooling done so far (°C·h),
        from which the surface's wetness follows. Evaporation is evaluated at the surface
        temperature and wetness at the start of each step.

        :param air: measured or scheduled air temperature at each grid point, held until the next.
        :param dt_hours: grid spacing.
        :param start: state at the first grid point.
        :return: states, one row per grid point; row 0 is ``start``.
        """
        n = self.CELLS
        state, gain = self._get_step(dt_hours)
        states = np.empty((len(air), n + 1))
        states[0] = start
        for k in range(len(air) - 1):
            wetness = np.exp(-states[k, n] / self.params.water_budget)
            cooling = self.params.evaporation * get_vapour_ratio(states[k, n - 1]) * wetness
            states[k + 1, :n] = np.minimum(
                state @ states[k, :n] + gain * (air[k] - cooling), BOILING_POINT
            )
            states[k + 1, n] = states[k, n] + cooling * dt_hours
        return states

    def get_probe_readings(self, states: np.ndarray) -> np.ndarray:
        return states[..., : self.CELLS] @ self._probe_weights

    def get_dryness(self, states: np.ndarray, weight_kg: float) -> "Dryness":
        """How much a roast of ``weight_kg`` dried out over ``states``, one row per grid point
        from the start of the cook."""
        # The model's own heat transfer at the surface: soak time = R² / α with α = k / (ρ·c), so
        # h·A = 3·Biot·m·c / soak time, with c = 3.5 kJ/(kg·K) for meat. 2.3 MJ evaporate 1 kg
        # of water.
        surface_w_per_k = 3 * self.params.biot * weight_kg * 3500 / (self.params.soak_hours * 3600)
        evaporated_kg = surface_w_per_k * states[-1, self.CELLS] * 3600 / 2.3e6
        peaks = states[:, : self.CELLS].max(axis=0)
        return Dryness(
            evaporated_g=round(evaporated_kg * 1000),
            evaporated_share=round(evaporated_kg / weight_kg, 3),
            overheated_share=round(float(self._mass_shares[peaks > 80].sum()), 3),
            mean_peak=round(float(self._mass_shares @ peaks), 1),
        )


class Dryness(BaseModel):
    """How much a roast dried out by the end of a simulated cook."""

    evaporated_g: float
    """Water evaporated from the surface; only good to about ±30-50 %, through the meat's heat
    capacity and the fitted Biot number and soak time."""
    evaporated_share: float
    """``evaporated_g`` as a share of the roast's weight."""
    overheated_share: float
    """Share of the meat's mass whose peak went above 80 °C, where the muscle proteins have
    squeezed out much of their water."""
    mean_peak: float
    """Mass-weighted mean of each shell's peak temperature, °C."""


class ParamEstimate(BaseModel):
    """One model parameter as low, median and high of its 68 % interval: from the weight alone
    (prior), and after the fit to the readings where there are any."""

    name: str
    """A field of ``ThermalParams``."""
    prior: tuple[float, float, float]
    fitted: tuple[float, float, float] | None
    source: Literal["readings", "mixed", "prior"] | None
    """What decides the fitted value: its interval is under half as wide as the prior's
    (readings), under 90 % (mixed), or barely narrower (prior). None without readings."""


@dataclass(frozen=True)
class ParamBelief:
    """Gaussian belief about the parameter vector of ``ThermalParams``: the prior, or the fit to a
    cook's readings with its uncertainty."""

    mean: np.ndarray
    cov: np.ndarray
    learned_from_cooks: int = 0
    """For a prior, the number of earlier cooks it comes from; 0 for the default prior."""

    LOWER: ClassVar[np.ndarray] = np.array([np.log(0.05), np.log(0.1), 0.0, 0.0, np.log(5.0)])
    UPPER: ClassVar[np.ndarray] = np.array([np.log(100.0), np.log(200.0), 1.0, 300.0, np.log(1e5)])

    @property
    def params(self) -> ThermalParams:
        return ThermalParams.from_vector(self.mean)

    @property
    def sd(self) -> np.ndarray:
        return np.sqrt(np.diag(self.cov))

    @classmethod
    def from_default(cls) -> "ParamBelief":
        """Loose prior for fitting a cook without logged turkeys to learn from: wide enough that
        the readings decide, centred on typical values for a 5-6 kg roast."""
        mean = np.array([np.log(11.0), np.log(3.0), 0.55, 35.0, np.log(400.0)])
        sd = np.array([1.0, 0.7, 0.1, 25.0, 1.5])
        return cls(mean, np.diag(sd**2))

    @classmethod
    def from_cooks(
        cls, fits: list["ParamBelief"], fit_weight_kg: float, weight_kg: float
    ) -> "ParamBelief":
        """Prior for a new roast from the full-cook fits of earlier ones.

        The mean is the fits' mean; the covariance is the fits' mean covariance plus the spread
        between them, so one cook gives a prior as narrow as its own fit. Soak time scales with
        radius², so with weight^(2/3): it is moved from ``fit_weight_kg`` to ``weight_kg``.

        :param fits: one belief per earlier cook, all of roasts weighing about ``fit_weight_kg``.
        """
        means = np.array([fit.mean for fit in fits])
        mean = means.mean(axis=0)
        mean[0] += 2 / 3 * np.log(weight_kg / fit_weight_kg)
        cov = np.mean([fit.cov for fit in fits], axis=0)
        if len(fits) > 1:
            cov += np.diag(means.var(axis=0, ddof=1))
        return cls(mean, cov, len(fits))

    @classmethod
    def run_fit(
        cls, air: np.ndarray, core: np.ndarray, dt_hours: float, prior: "ParamBelief"
    ) -> "ParamBelief":
        """Fit the parameters to a cook's readings, starting from an even core temperature; the
        covariance is the Gauss-Newton approximation at the optimum.

        Readings 40 s apart are far from independent, so each counts as dt / 15 min of one
        observation with 1 °C error; that keeps the prior effective early in a cook.
        """
        reading_weight = np.sqrt(dt_hours / 0.25)
        start = SphereHeatModel.get_start(core[0])
        prior_sd = prior.sd

        def get_residuals(x: np.ndarray) -> np.ndarray:
            model = SphereHeatModel(ThermalParams.from_vector(x))
            predicted = model.get_probe_readings(model.run(air, dt_hours, start))
            return np.r_[(predicted - core) * reading_weight, (x - prior.mean) / prior_sd]

        fit = least_squares(get_residuals, prior.mean, bounds=(cls.LOWER, cls.UPPER))
        return cls(fit.x, np.linalg.pinv(fit.jac.T @ fit.jac))

    def run_samples(self, get_core: Callable[[SphereHeatModel], np.ndarray]) -> np.ndarray:
        """Core curves of 40 parameter sets drawn from the belief, one row each, as ``get_core``
        simulates them. The draws are clipped to the fit bounds and seeded, so a band does not
        flicker between requests."""
        draws = np.random.default_rng(0).multivariate_normal(self.mean, self.cov, 40)
        return np.array(
            [
                get_core(SphereHeatModel(ThermalParams.from_vector(x)))
                for x in np.clip(draws, self.LOWER, self.UPPER)
            ]
        )

    def list_estimates(self, fit: "ParamBelief | None") -> list[ParamEstimate]:
        """This belief as the prior beside ``fit``, per parameter in its own unit."""

        names = [field.name for field in fields(ThermalParams)]

        def get_interval(belief: ParamBelief, i: int) -> tuple[float, float, float]:
            values = belief.mean[i] + np.array([-1, 0, 1]) * belief.sd[i]
            low, mid, high = np.exp(values) if names[i] in ThermalParams.LOG_SCALED else values
            return round(float(low), 3), round(float(mid), 3), round(float(high), 3)

        def get_source(i: int) -> Literal["readings", "mixed", "prior"] | None:
            if fit is None:
                return None
            ratio = fit.sd[i] / self.sd[i]
            return "readings" if ratio < 0.5 else "mixed" if ratio < 0.9 else "prior"

        return [
            ParamEstimate(
                name=name,
                prior=get_interval(self, i),
                fitted=get_interval(fit, i) if fit else None,
                source=get_source(i),
            )
            for i, name in enumerate(names)
        ]


def get_band(cores: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """10th and 90th percentile of sampled core curves, one row per sample."""
    return np.percentile(cores, 10, axis=0), np.percentile(cores, 90, axis=0)


def get_ready_range(cores: np.ndarray, target: float) -> tuple[int | None, int | None]:
    """Grid index by which 10 % and 90 % of the sampled core curves reached ``target``; None
    where fewer reached it within the curves."""
    reached = cores >= target
    first = np.where(reached.any(axis=1), reached.argmax(axis=1), np.inf)
    low, high = np.percentile(first, [10, 90], method="higher")
    return (
        int(low) if np.isfinite(low) else None,
        int(high) if np.isfinite(high) else None,
    )


class Projection(BaseModel):
    """What a forecast and a plan share: the likely band, the dryness and the parameters."""

    core_low: list[float]
    core_high: list[float]
    """10th and 90th percentile of the core over the parameter sets ``ParamBelief.run_samples``
    draws."""
    dryness: Dryness | None
    """From the start of the cook to the core reaching the target, for a plan through the rest as
    well; None if the core does not reach the target."""
    estimates: list[ParamEstimate]
    prior_cooks: int
    """Finished turkeys the prior comes from; 0 for the default prior."""
