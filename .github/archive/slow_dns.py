"""An office's name server that is slow for IPv6: it says "none" to such a question, and every 20th gets no answer."""
import socket

server = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
server.bind(("127.0.0.1", 5354))
asked = 0
while True:
    data, sender = server.recvfrom(4096)
    end = 12
    while data[end]:
        end += data[end] + 1
    if int.from_bytes(data[end + 1:end + 3], "big") == 28:
        asked += 1
        if asked % 20 == 0:
            print("unanswered", asked, flush=True)
            continue
    # The same question back, no answers, no error.
    server.sendto(data[:2] + b"\x81\x80" + b"\0\1\0\0\0\0\0\0" + data[12:end + 5], sender)
