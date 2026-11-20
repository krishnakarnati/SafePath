"""Shared ArcGIS response handling for the walking and cycling pipelines."""

import logging
import time
from collections.abc import Callable, Sequence

logger = logging.getLogger(__name__)


def fetch_json(
    url: str,
    load: Callable[[], dict],
    *,
    error: Callable[[object], Exception],
    delays: Sequence[int | None],
    retryable: Callable[[Exception], bool],
    report_retry: Callable[[str, Exception, int], None] | None = None,
) -> dict:
    """Attempt a request per delay. A final numeric delay preserves legacy backoff."""
    for attempt, delay in enumerate(delays, start=1):
        try:
            page = load()
            if "error" in page:
                raise error(page["error"])
            return page
        except Exception as exc:
            if delay is None or not retryable(exc):
                raise
            if report_retry is None:
                logger.warning("ArcGIS request failed (%s). Retrying %s", exc, url)
            else:
                report_retry(url, exc, delay)
            time.sleep(delay)
            if attempt == len(delays):
                raise
    raise ValueError("ArcGIS retry policy must contain at least one attempt")
