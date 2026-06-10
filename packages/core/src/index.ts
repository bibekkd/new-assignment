export * from "./hlc";
export * from "./types";
export * from "./reducer";

/** Tiny UUID v4-ish generator (no deps). Stable enough for opIds/sessionIds. */
export function uuid(): string {
  // Not cryptographically strong — fine for client-generated ids here.
  const h = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0");
  return `${h()}${h()}-${h()}-4${h().slice(1)}-${((Math.random() * 4) | 8).toString(
    16
  )}${h().slice(1)}-${h()}${h()}${h()}`;
}
