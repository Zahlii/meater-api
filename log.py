"""Poll the MEATER Cloud and append each live probe's readings to live/<cook id>.csv.

The public API's /v1/devices returns only the current reading of a running cook, so the web app
(meater_api/server.py) reads these files to show and forecast it.
"""

import csv
import logging
import time
from datetime import datetime
from pathlib import Path

import requests

from meater_api.api import MEATERAPI, MeaterSettings
from meater_api.cooks import LIVE_FOLDER

POLL_SECONDS = 40

logger = logging.getLogger(__name__)


def save_readings(meater: MEATERAPI, folder: Path):
    """Append the current reading of every live probe to its cook's csv file."""
    for device in meater.get_live_devices():
        path = folder / f"{device.cook.id}.csv"
        new = not path.exists()
        with path.open("a", encoding="utf8", newline="") as fp:
            writer = csv.writer(fp)
            if new:
                logger.info(
                    "New cook %s (%s), writing %s",
                    device.cook.id,
                    device.cook.name,
                    path,
                )
                writer.writerow(["time", "ambient", "internal", "remaining", "target", "name"])
            writer.writerow(
                [
                    datetime.fromtimestamp(device.updated_at).isoformat(),
                    device.temperature.ambient,
                    device.temperature.internal,
                    device.cook.time.remaining,
                    device.cook.temperature.target,
                    device.cook.name,
                ]
            )


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
    settings = MeaterSettings()
    meater = MEATERAPI(settings.email, settings.password)
    LIVE_FOLDER.mkdir(exist_ok=True)
    logger.info("Logging live probes every %d s to %s", POLL_SECONDS, LIVE_FOLDER.resolve())

    while True:
        try:
            save_readings(meater, LIVE_FOLDER)
        except requests.RequestException as e:
            # Wi-Fi drops and cloud hiccups heal by themselves; the next poll tries again.
            logger.warning("Poll failed, retrying in %d s: %s", POLL_SECONDS, e)
        time.sleep(POLL_SECONDS)
