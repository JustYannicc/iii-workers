"""Access's provisioning listener: loopback inside the task until --provisioning publishes it."""

PORT = 39872
HOST_PORT = 18372
PUBLISHED = {"host_ip": "127.0.0.1", "published": HOST_PORT, "target": PORT, "protocol": "tcp"}
# Moves this listener alone. Access keeps its internal API on task loopback.
ACCESS_ENV = {"ACCESS_SCIM_HOST": "0.0.0.0"}
