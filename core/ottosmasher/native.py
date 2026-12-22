"""Project-local native modules, shared by the model and media engines."""
import importlib.machinery
import importlib.util
import os
import platform
import sys
from functools import cache
from pathlib import Path
from types import ModuleType

from .core.errors import CoreError


def platform_tag() -> str:
    machine = platform.machine().lower()
    machine = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64"}.get(machine, machine)
    return f"{sys.platform}-{machine}"


def native_dir() -> Path:
    env = os.environ.get("OTTO_NATIVE_DIR")
    if env:
        return Path(env)
    from . import resources

    return resources.root() / "third_party" / "native" / platform_tag()


@cache
def load(name: str) -> ModuleType:
    d = native_dir()
    for suffix in importlib.machinery.EXTENSION_SUFFIXES:
        path = d / (name + suffix)
        if path.is_file():
            spec = importlib.util.spec_from_file_location(name, path)
            assert spec and spec.loader
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod
    raise CoreError("native-missing", name=name, path=str(d))
