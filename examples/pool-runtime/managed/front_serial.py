"""Serial front work with explicit joins and no interpreter shutdown hook."""
from concurrent.futures import Future
from queue import SimpleQueue
from threading import Thread


class Serial:
    """A stuck operation blocks proof of removal, never supervisor process exit.

    ThreadPoolExecutor would join its workers again, without a deadline, at
    interpreter exit. Only the front's daemon threads wait for this queue.
    """

    def __init__(self):
        self.queue = SimpleQueue()
        self.worker = Thread(target=self._run, daemon=True, name="front-operation")
        self.worker.start()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.queue.put(None)
        self.worker.join()

    def submit(self, action, *args):
        future = Future()
        self.queue.put((future, action, args))
        return future

    def _run(self):
        while (item := self.queue.get()) is not None:
            future, action, args = item
            try:
                future.set_result(action(*args))
            except BaseException as error:
                future.set_exception(error)
