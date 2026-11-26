"""JSON transport without repeated conversion; public, immutable layer representations."""
import gzip
import hashlib

import orjson
from fastapi import Request, Response


class JSONBytesResponse(Response):
    media_type = 'application/json'

    def render(self, content) -> bytes:
        return orjson.dumps(content)


class StaticJSON:
    """Serialize/compress once per loaded dataset, never cache personal route responses."""

    def __init__(self, content):
        raw = orjson.dumps(content)
        self.bodies = {False: raw, True: gzip.compress(raw, compresslevel=6, mtime=0)}
        self.etags = {key: '"' + hashlib.sha256(body).hexdigest() + '"' for key, body in self.bodies.items()}

    def response(self, request: Request) -> Response:
        qualities = {}
        for item in request.headers.get('accept-encoding', '').lower().split(','):
            name, *params = item.strip().split(';')
            try:
                qualities[name] = next((float(p.strip()[2:]) for p in params if p.strip().startswith('q=')), 1.)
            except ValueError:
                qualities[name] = 0.
        zipped = qualities.get('gzip', qualities.get('*', 0.)) > 0
        headers = {'Vary': 'Accept-Encoding', 'ETag': self.etags[zipped],
                   'Cache-Control': 'public, max-age=0, must-revalidate'}
        tags = [tag.strip().removeprefix('W/') for tag in request.headers.get('if-none-match', '').split(',')]
        if '*' in tags or self.etags[zipped] in tags:
            return Response(status_code=304, headers=headers)
        # Mark even the identity representation as finished so outer gzip middleware
        # cannot recompress it (e.g. on an explicit gzip;q=0 request).
        headers['Content-Encoding'] = 'gzip' if zipped else 'identity'
        return Response(self.bodies[zipped], media_type='application/json', headers=headers)
