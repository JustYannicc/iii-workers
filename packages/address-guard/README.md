# address-guard

Keeps a worker that opens links from being used to reach what only its host can reach: the host's own services, the private network around it, a tailnet. `signalbox-reader` and `signalbox-media` use it.

- `checkAddress(url, allowPrivate)`: an Effect that fails with `AddressRefused` (`reason`: `blocked_address`, `not_found`, `failed` or `timeout`) when the link's host is, or resolves to, an address that is not public. Check the link given, and again every redirect the worker follows itself.
- `isPrivateAddress(address)`: true for loopback, private, link-local, carrier-grade NAT (where tailnets live), multicast, reserved, and every IPv6 form that wraps an IPv4 address.

A name is looked up here and again by whatever makes the request, so a name that changes its answer in between gets through. Whatever makes the request must refuse private addresses on its own too: iii's `web` worker with `allow_loopback: false`, a container on a network that reaches the internet only.
