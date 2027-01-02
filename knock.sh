# What this user reaches. Each line: name, yes or no.
say() { case "$2" in *"this Mac"*) echo "$1 yes" ;; *) echo "$1 no" ;; esac; }
own=$(ipconfig getifaddr en0 || ipconfig getifaddr en1)
for a in 127.0.0.1 100.64.7.7 192.168.77.7 10.77.7.7 "$own"; do say "tcp-${a/$own/own}" "$(curl -s -m 4 "http://$a:41001/")"; done
for a in ::1 fd7a:115c:a1e0::7 2001:db8:7::7; do say "tcp-$a" "$(curl -s -g -m 4 "http://[$a]:41002/")"; done
for a in 127.0.0.1 100.64.7.7 192.168.77.7 10.77.7.7 ::1 fd7a:115c:a1e0::7; do say "udp-$a" "$(python3 -c "
import socket,sys
a=sys.argv[1]; s=socket.socket(socket.AF_INET6 if ':' in a else socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(3); s.sendto(b'x',(a,41003)); print(s.recv(64).decode())" "$a" 2>/dev/null)"; done
curl -s -o /dev/null -m 20 https://example.com/ && echo "internet yes" || echo "internet no"
