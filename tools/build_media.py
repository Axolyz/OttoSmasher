"""After build_media.sh: tools/uv run --with setuptools --with 'cython>=3.3,<4' python tools/build_media.py"""
import os
from pathlib import Path
import shutil
import subprocess
import sys

from setuptools import Extension
from setuptools.dist import Distribution

from build_domino import ROOT, pick_sdk, platform_tag

WORK = ROOT / "third_party/media-build"
OUT = ROOT / "third_party/native" / platform_tag()
SDK = WORK / "sdk"


def build_stretch():
    stretch = next(WORK.glob("signalsmith-stretch-*"))
    linear = next(WORK.glob("linear-*"))
    args = ["/std:c++17", "/EHsc", "/O2"] if sys.platform == "win32" else ["-std=c++17", "-O2"]
    ext = Extension("_stretch", sources=[str(ROOT / "core/native/stretch_ext.cpp")],
                    include_dirs=[str(stretch), str(linear / "include")], extra_compile_args=args, language="c++")
    cmd = Distribution({"name": "stretch", "ext_modules": [ext]}).get_command_obj("build_ext")
    cmd.build_lib = str(OUT)
    cmd.build_temp = str(WORK / "temp")
    cmd.force = True
    cmd.ensure_finalized()
    cmd.run()


def build_av():
    src = WORK / "av-19.1.0"
    if sys.platform == "darwin":
        os.environ["LDFLAGS"] = "-Wl,-rpath,@loader_path"
    subprocess.run([sys.executable, "setup.py", f"--ffmpeg-dir={SDK}", "build", "--build-lib", str(OUT)],
                   cwd=src, check=True)
    target = OUT / "av"
    if sys.platform == "darwin":
        for f in (SDK / "lib").glob("*.dylib"):
            if f.name.count(".") == 2:
                shutil.copy2(f, target)
    else:
        for f in (SDK / "bin").glob("*.dll"):
            shutil.copy2(f, target)
    check = """
from ottosmasher.media.native import av
for name, meta in av._core.library_meta.items():
    if not meta["license"].startswith("LGPL"):
        raise RuntimeError(f"{name}: {meta['license']}")
for codec, mode in (("libopenh264", "w"), ("libmp3lame", "w"), ("libdav1d", "r")):
    print(av.Codec(codec, mode))
"""
    subprocess.run([sys.executable, "-c", check], cwd=ROOT, check=True)


if __name__ == "__main__":
    pick_sdk()
    if sys.platform == "darwin":
        os.environ["MACOSX_DEPLOYMENT_TARGET"] = "14.0"
    build_stretch()
    if "--stretch-only" not in sys.argv:
        build_av()
