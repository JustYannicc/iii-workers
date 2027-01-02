"""Stands between the pool and its database, and hands on each of the database's answers so many milliseconds later. It reads nothing: the
connection stays encrypted from end to end.

Like `slow_database.mjs`, but exact to a fraction of a millisecond, which a timer of node isn't, and the delay can be changed while the
pool runs: a line on its input is the new delay in ms. It answers each line with what it has handed on so far.
"""
import asyncio
import json
import selectors
import signal
import socket
import sys
import time


class Relay:
    def __init__(self, host, port, ms):
        self.host, self.port, self.wait, self.answers, self.connections = host, port, ms / 1000, 0, 0

    def told(self):
        print(json.dumps({"answers": self.answers, "connections": self.connections, "own processor s": round(time.process_time(), 2)}), flush=True)

    async def later(self, rows, writer):
        """In the order in which they came, whatever the delay has become since."""
        while (row := await rows.get()) is not None:
            due, data = row
            if (rest := due - time.monotonic()) > 0:
                await asyncio.sleep(rest)
            writer.write(data)
            await writer.drain()

    async def back(self, reader, writer):
        rows = asyncio.Queue()
        sender = asyncio.create_task(self.later(rows, writer))
        try:
            while data := await reader.read(65536):
                self.answers += 1
                rows.put_nowait((time.monotonic() + self.wait, data))
        finally:
            # What it said last still arrives.
            rows.put_nowait(None)
            await sender

    @staticmethod
    async def forth(reader, writer):
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()

    async def serve(self, reader, writer):
        self.connections += 1
        far = None
        try:
            there, far = await asyncio.open_connection(self.host, self.port)
            for one in (writer, far):
                one.get_extra_info("socket").setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            ways = [asyncio.create_task(self.back(there, writer)), asyncio.create_task(self.forth(reader, far))]
            _, open_ = await asyncio.wait(ways, return_when=asyncio.FIRST_COMPLETED)
            for way in open_:
                way.cancel()
            await asyncio.gather(*ways, return_exceptions=True)
        except OSError:
            pass
        finally:
            for one in (writer, far):
                if one:
                    one.close()

    async def run(self):
        loop, over = asyncio.get_running_loop(), asyncio.Event()
        loop.add_signal_handler(signal.SIGTERM, over.set)
        server = await asyncio.start_server(self.serve, self.host, 0)
        print(server.sockets[0].getsockname()[1], flush=True)
        orders = asyncio.StreamReader()
        await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(orders), sys.stdin)

        async def obey():
            while line := await orders.readline():
                self.wait = float(line) / 1000
                self.told()

        task = asyncio.create_task(obey())
        await over.wait()
        task.cancel()
        self.told()


if __name__ == "__main__":
    # `select` waits for exact fractions of a millisecond, `epoll` only for whole ones.
    with asyncio.Runner(loop_factory=lambda: asyncio.SelectorEventLoop(selectors.SelectSelector())) as runner:
        runner.run(Relay(sys.argv[1], int(sys.argv[2]), float(sys.argv[3])).run())
