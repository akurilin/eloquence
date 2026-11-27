"""Read machine-specific settings from the environment or .env."""

import os
import shlex
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


# Read only the named value; never execute the environment file or return its contents.
def env_value(name):
    if os.environ.get(name):
        return os.environ[name]
    env_file = ROOT / ".env"
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            key, separator, value = line.removeprefix("export ").partition("=")
            if separator and key.strip() == name:
                parts = shlex.split(value, comments=True)
                return parts[0] if len(parts) == 1 else ""
    return ""
