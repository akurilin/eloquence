"""Bound local operation logs without recording audio or request data."""

from contextlib import contextmanager
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import time

LOG_DIRECTORY = Path.home() / "Library" / "Logs" / "Eloquence"
MAX_LOG_BYTES = 2 * 1024 * 1024
LOG_BACKUPS = 2
MAX_PROCESS_LOGS = 10


def process_is_running(path):
    try:
        pid = int(path.stem.rsplit("-", 1)[1])
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except (OSError, ValueError):
        return True


def make_logger(component):
    logger = logging.getLogger(f"eloquence.{component}")
    logger.setLevel(logging.INFO)
    logger.propagate = False
    if logger.handlers:
        return logger
    try:
        LOG_DIRECTORY.mkdir(parents=True, exist_ok=True)
        # Each process owns a file; rotation cannot race with another process.
        files = sorted((path for path in LOG_DIRECTORY.glob(f"{component}-*.log")
                        if not process_is_running(path)), key=lambda path: path.stat().st_mtime)
        for old in files[:max(0, len(files) - MAX_PROCESS_LOGS + 1)]:
            old.unlink(missing_ok=True)
            for backup in range(1, LOG_BACKUPS + 1):
                Path(f"{old}.{backup}").unlink(missing_ok=True)
        handler = RotatingFileHandler(LOG_DIRECTORY / f"{component}-{os.getpid()}.log",
                                      maxBytes=MAX_LOG_BYTES, backupCount=LOG_BACKUPS)
        formatter = logging.Formatter("%(asctime)sZ %(levelname)s pid=%(process)d %(message)s",
                                      datefmt="%Y-%m-%dT%H:%M:%S")
        formatter.converter = time.gmtime
        handler.setFormatter(formatter)
        logger.addHandler(handler)
    except OSError:
        logger.addHandler(logging.StreamHandler())
        logger.warning("operation=logging status=file_unavailable")
    return logger


@contextmanager
def operation(logger, name, **fields):
    details = " ".join(f"{key}={value}" for key, value in fields.items())
    started = time.monotonic()
    logger.info("operation=%s status=start %s", name, details)
    try:
        yield
    except BaseException as error:
        logger.error("operation=%s status=failed duration_seconds=%.3f error_type=%s %s",
                     name, time.monotonic() - started, type(error).__name__, details)
        raise
    else:
        logger.info("operation=%s status=success duration_seconds=%.3f %s",
                    name, time.monotonic() - started, details)
