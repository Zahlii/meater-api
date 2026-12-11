# MEATER Cloud API

This is a first draft to access data from the (private) MEATER Cloud API, reverse engineered from the iOS app.
Unlike the public API documented in https://github.com/apption-labs/meater-cloud-public-rest-api, the private API
also exposes (finished) cooks and allows access to all their historical temperature data, even without the probe being available in-app.

For now, this serves as a proof-of-concept, thus use at your own risk.

Note - most temperature-related fields seem to contain the values as °C, multiplied by 32.

![example.png](example.png)

## Setup

Install [uv](https://docs.astral.sh/uv/), then run `uv sync`. The account login comes from the environment or a
`.env` file in the repository root; `MeaterSettings` in `meater_api/api.py` lists the variables. The client keeps
its tokens in `config.json`. Both files are gitignored.

`./prepare.sh` formats, lints and typechecks the Python code (ruff and ty) and lints and builds the frontend.

## Cook-time forecast app

A web app that plans a roast before it starts and forecasts a running or finished cook from its probe readings.
It is meant for large roasts at low oven temperatures, such as a whole turkey.

Run it from the repository root:

```sh
npm --prefix frontend install && npm --prefix frontend run build
uv run uvicorn meater_api.server:app --port 8600
```

The server then serves the built frontend at http://localhost:8600. For frontend development, run
`npm --prefix frontend run dev` as well: Vite serves on port 5180 and passes `/api` on to port 8600.

The public API only returns a running cook's current reading. To forecast a cook while it runs, start the logger
when the roast goes in and leave it running:

```sh
uv run python log.py
```

It appends every probe's reading to `live/<cook id>.csv`, and the app lists those cooks as LIVE.

### How the forecast works

The physics model is in `meater_api/thermal.py`. A forecast for a cook (`meater_api/cooks.py`) fits the model
to the cook's readings; a plan (`meater_api/plans.py`) runs it on an oven schedule and a rest before the roast
starts. Both start from a prior learned from every finished whole turkey in the MEATER Cloud. The cloud has no
weights, so the app always asks for the roast's weight and assumes one for those turkeys
(`FINISHED_COOK_KG` in `meater_api/cooks.py`).
