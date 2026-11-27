"""Install verified, local Silero and ONNX Runtime files for the web worker."""

import base64
import hashlib
import io
import os
from pathlib import Path
import tarfile
import tempfile
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
ASSET_DIRECTORY = ROOT / ".build" / "voice-activity"
MODEL_VERSION = "5.1.2"
MODEL_COMMIT = "6478567951ae5c9979ad7b234185b5515f4be7a1"
MODEL_BASE_URL = f"https://raw.githubusercontent.com/snakers4/silero-vad/{MODEL_COMMIT}"
RUNTIME_VERSION = "1.20.1"
RUNTIME_URL = f"https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-{RUNTIME_VERSION}.tgz"
RUNTIME_INTEGRITY = "TePF6XVpLL1rWVMIl5Y9ACBQcyCNFThZON/jgElNd9Txb73CIEGlklhYR3UEr1cp5r0rbGI6nDwwrs79g7WjoA=="
DOWNLOAD_TIMEOUT_SECONDS = 60
# Both projects use MIT. Keep the license texts beside the verified binaries.
DIRECT_FILES = {
    "silero-vad.onnx": (f"{MODEL_BASE_URL}/src/silero_vad/data/silero_vad.onnx",
                        "2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f"),
    "silero-LICENSE": (f"{MODEL_BASE_URL}/LICENSE",
                       "2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b"),
    "ort-LICENSE": (f"https://raw.githubusercontent.com/microsoft/onnxruntime/v{RUNTIME_VERSION}/LICENSE",
                    "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c"),
}
RUNTIME_FILES = {
    "ort.wasm.min.js": "e66568724f8848e57cc2a56e4bea3a5b86ce3ff81b2da11eac8ed7ab02b27bd4",
    "ort-wasm-simd-threaded.mjs": "745eb7c0ce6f18a6aa521971b2877babc7ffb27eecb58ab3bc6e5ef4692672e8",
    "ort-wasm-simd-threaded.wasm": "207d02be4591c156b0a98f024f3d58005b5b04c92274d759fb390338c63559ea",
}
ASSET_TYPES = {
    "silero-vad.onnx": "application/octet-stream",
    "ort.wasm.min.js": "text/javascript; charset=utf-8",
    "ort-wasm-simd-threaded.mjs": "text/javascript; charset=utf-8",
    "ort-wasm-simd-threaded.wasm": "application/wasm",
    "silero-LICENSE": "text/plain; charset=utf-8",
    "ort-LICENSE": "text/plain; charset=utf-8",
}


def valid_file(name, digest):
    path = ASSET_DIRECTORY / name
    return path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == digest


def install_file(name, data, digest):
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Voice activity asset checksum failed: {name}")
    # Replace whole files so an interrupted download cannot become a cached asset.
    with tempfile.NamedTemporaryFile(dir=ASSET_DIRECTORY, delete=False) as target:
        temporary = Path(target.name)
        try:
            target.write(data)
            target.flush()
            os.replace(temporary, ASSET_DIRECTORY / name)
        finally:
            temporary.unlink(missing_ok=True)


def download(url):
    with urlopen(url, timeout=DOWNLOAD_TIMEOUT_SECONDS) as response:
        return response.read()


def ensure_assets():
    ASSET_DIRECTORY.mkdir(parents=True, exist_ok=True)
    for name, (url, digest) in DIRECT_FILES.items():
        if not valid_file(name, digest):
            print(f"Downloading voice activity asset: {name}", flush=True)
            install_file(name, download(url), digest)
    missing = [name for name, digest in RUNTIME_FILES.items() if not valid_file(name, digest)]
    if missing:
        print(f"Downloading ONNX Runtime Web {RUNTIME_VERSION}", flush=True)
        package = download(RUNTIME_URL)
        if hashlib.sha512(package).digest() != base64.b64decode(RUNTIME_INTEGRITY):
            raise ValueError("Voice activity runtime package checksum failed")
        # Read only named members; never extract paths from the npm archive.
        with tarfile.open(fileobj=io.BytesIO(package), mode="r:gz") as archive:
            for name in missing:
                member = archive.extractfile(f"package/dist/{name}")
                if member is None:
                    raise ValueError(f"Voice activity runtime file missing: {name}")
                install_file(name, member.read(), RUNTIME_FILES[name])
