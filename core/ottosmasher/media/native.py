"""Load only the project-built PyAV package and its adjacent LGPL libraries."""
import importlib.util
import sys
from contextlib import contextmanager
from threading import Event

from ..core.errors import CoreError
from ..native import native_dir


def _load_av():
    path = native_dir() / "av" / "__init__.py"
    if not path.is_file():
        raise CoreError("native-missing", name="av", path=str(path))
    if "av" in sys.modules:
        if sys.modules["av"].__file__ != str(path):
            raise ImportError("another PyAV build is already loaded")
        return sys.modules["av"]
    spec = importlib.util.spec_from_file_location("av", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules["av"] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        sys.modules.pop("av", None)
        raise
    return module


av = _load_av()


class DecodeTask:
    """Cooperative cancellation between decoded frames, preserving the queue's kill/poll contract."""
    def __init__(self):
        self.cancel = Event()
        self.done = False

    def kill(self):
        self.cancel.set()

    def poll(self):
        return 0 if self.done else None

    def check(self):
        if self.cancel.is_set():
            raise InterruptedError("media operation cancelled")


@contextmanager
def operation(register=None):
    task = DecodeTask()
    if register:
        register(task)
    try:
        task.check()
        yield task
    finally:
        task.done = True


def audio_layout(context):
    """WAV often carries a channel count with no speaker mask."""
    if context.layout.name.endswith(" channels"):
        return av.AudioLayout(f"{context.channels}c")
    return context.layout
