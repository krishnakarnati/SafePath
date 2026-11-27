"""Stop request-local CPU work at safe boundaries when its caller disconnects."""
from contextvars import ContextVar
from threading import Event

import anyio
from fastapi import Request, Response
from starlette.concurrency import run_in_threadpool

_cancelled: ContextVar[Event | None] = ContextVar('route_cancelled', default=None)


class ComputationCancelled(Exception):
    pass


def checkpoint():
    event = _cancelled.get()
    if event is not None and event.is_set():
        raise ComputationCancelled()


async def run_computation(request: Request, function, *args):
    """Keep CPU work off the event loop; do not interrupt shared cache publication."""
    event = Event()
    token = _cancelled.set(event)

    async def watch():
        while True:
            if await request.is_disconnected():
                event.set()
                return
            await anyio.sleep(.1)

    try:
        error = None
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(watch)
            try:
                # Cancellation is cooperative; never abandon a still-running cache writer.
                result = await run_in_threadpool(function, *args)
            except ComputationCancelled:
                result = Response(status_code=499)
            except Exception as exc:
                # Re-raise outside the task group so HTTP errors retain their status,
                # rather than being wrapped in an ExceptionGroup.
                error = exc
            finally:
                tasks.cancel_scope.cancel()
        if error is not None:
            raise error
        return result
    finally:
        _cancelled.reset(token)
