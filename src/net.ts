import { readFileSync } from "node:fs";
import { rootCertificates } from "node:tls";
import { Agent, fetch as undiciFetch } from "undici";
import { expandHome, type Profile } from "./core.js";

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) =>
  Promise<{ status: number; ok: boolean; text(): Promise<string>; arrayBuffer?(): Promise<ArrayBuffer>; headers?: { get(name: string): string | null } }>;

const agents = new Map<string, Agent>();

/**
 * fetch for a profile. With `caFile` the profile's requests trust the system roots plus that file;
 * other requests of the process (the documentation, other profiles) are not affected.
 */
export function profileFetch(p: Profile): FetchLike {
  if (!p.caFile) return (url, init) => fetch(url, init);
  const file = expandHome(p.caFile);
  let agent = agents.get(file);
  if (!agent) {
    agent = new Agent({ connect: { ca: [...rootCertificates, readFileSync(file, "utf8")] } });
    agents.set(file, agent);
  }
  const dispatcher = agent;
  return (url, init) => undiciFetch(url, { ...init, dispatcher });
}
