// Which addresses staging may be at. A name an owner listed can come to lead
// into their own network (a changed record, a rebound one), where routers
// and other machines answer anyone who asks from the inside. So only
// addresses the public internet routes are taken, and whatever isn't known
// to be one is refused.
import { BlockList, isIPv4, isIPv6 } from "node:net";

const closed = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  // Multicast, reserved and broadcast.
  ["224.0.0.0", 3],
] as const) {
  closed.addSubnet(net, bits, "ipv4");
}

const open6 = new BlockList();
open6.addSubnet("2000::", 3, "ipv6");
/** Inside 2000::/3, and yet no address of a public machine, or one that carries an IPv4 address inside. */
const closed6 = new BlockList();
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  closed6.addSubnet(net, bits, "ipv6");
}

/** Whether `address`, as the resolver gave it, is one of the public internet's. */
export function isPublic(address: string): boolean {
  if (isIPv4(address)) return !closed.check(address, "ipv4");
  // A zone (`fe80::1%en0`) is a link's own; a mapped IPv4 address (`::ffff:…`) isn't in 2000::/3.
  if (!isIPv6(address) || address.includes("%")) return false;
  return open6.check(address, "ipv6") && !closed6.check(address, "ipv6");
}
