"""Optional numeric derivatives: no pickle, source-bound, checksummed, atomic writes."""
import hashlib
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import BadZipFile

import numpy as np
import orjson


def checksum(arrays):
    digest = hashlib.sha256()
    for name, array in sorted(arrays.items()):
        digest.update(orjson.dumps([name, array.dtype.str, array.shape]))
        digest.update(memoryview(np.ascontiguousarray(array)).cast('B'))
    return digest.hexdigest()


def read_arrays(path, identity, names, length):
    try:
        with np.load(path, allow_pickle=False) as saved:
            meta = orjson.loads(str(saved['metadata']))
            if meta['identity'] != identity or set(saved.files) != {*names, 'metadata'}:
                return None
            arrays = {name: saved[name] for name in names}
        if any(a.shape != (length,) or a.dtype != np.dtype('float64') or not np.isfinite(a).all()
               for a in arrays.values()):
            return None
        return arrays if checksum(arrays) == meta['checksum'] else None
    except (OSError, ValueError, KeyError, TypeError, EOFError, BadZipFile):
        return None


def write_arrays(path, identity, arrays):
    temporary = None
    try:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        metadata = orjson.dumps(dict(identity=identity, checksum=checksum(arrays))).decode()
        with NamedTemporaryFile(dir=path.parent, suffix='.npz', delete=False) as file:
            temporary = Path(file.name)
            np.savez_compressed(file, metadata=metadata, **arrays)
        temporary.replace(path)
    except OSError:
        # A read-only disk or interrupted derivative write must not prevent routing.
        pass
    finally:
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
