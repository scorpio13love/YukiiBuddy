"""Install the tested Chinese BGE model, checking both artifacts before use."""
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen
from tempfile import TemporaryDirectory

root = Path(__file__).resolve().parents[1] / '.local' / 'bge-small-zh'
root.mkdir(parents=True, exist_ok=True)
base = 'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main/'
files = {
    'tokenizer.json': '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26',
    'onnx/model_quantized.onnx': '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc',
}
with TemporaryDirectory(dir=root) as tmp:
    for name, expected in files.items():
        target = root / Path(name).name
        if target.exists() and sha256(target.read_bytes()).hexdigest() == expected:
            continue
        with urlopen(base + name, timeout=90) as response:
            data = response.read()
        if sha256(data).hexdigest() != expected:
            raise ValueError('Unexpected model checksum for ' + name)
        (Path(tmp) / target.name).write_bytes(data)
    for item in Path(tmp).iterdir():
        item.replace(root / item.name)
print('BGE model verified')
