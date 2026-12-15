// Roles for a deployment with several machines (docs/MULTI-SERVER.md).
//
//   LINED_ROLE=main  Site, lobby, chat, ranked, and the placement decision:
//                    every public match is created on a game server.
//   LINED_ROLE=game  Runs matches. It has its own hostname (server1.lineddots.win)
//                    so a browser can open the match socket on it, and it
//                    reports its load to the shared store so the main server
//                    picks the emptiest machine.
//   unset            Single-server default: this process does everything.
//
// The main server asks a game server to create a room over HTTP, signed with
// LINED_NODE_SECRET. The game server answers with the room id, and the browser
// is told which hostname to open its match socket on. No game packet crosses
// the main server, so a match costs no extra hop.

import fs from 'node:fs';
import path from 'node:path';
import { heartbeatNode, listLiveNodes, type LiveNodeRow } from './db';

export type NodeRole = 'single' | 'main' | 'game';

// The image layout sets the role. The site image has dist/ and no service
// folder (main). The game image has no dist/ and no service folder (game).
// A full checkout has service folders, so it stays single unless overridden.
function detectNodeRole(): NodeRole {
  const raw = (process.env.LINED_ROLE ?? '').trim().toLowerCase();
  if (raw === 'main' || raw === 'game') return raw;
  const root = process.cwd();
  if (!fs.existsSync(path.join(root, 'server/services'))) {
    return fs.existsSync(path.join(root, 'dist/index.html')) ? 'main' : 'game';
  }
  return 'single';
}

export const NODE_ROLE: NodeRole = detectNodeRole();

// This machine's public origin, no trailing slash. Empty = local-only.
export const NODE_PUBLIC_URL = (process.env.LINED_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');

// Shared secret for the main → game room request. Shorter than 16 characters is
// treated as unset: placement stays off and the endpoint refuses every caller.
const NODE_SECRET = (process.env.LINED_NODE_SECRET ?? '').trim();
const NODE_CAPACITY = Math.max(1, parseInt(process.env.LINED_NODE_CAPACITY ?? '200', 10) || 200);

// Stable id for this machine in the registry: LINED_NODE_ID, or its hostname,
// so a restart replaces its own row instead of adding a second one.
export const NODE_ID = (() => {
  const configured = (process.env.LINED_NODE_ID ?? '').trim();
  if (configured) return configured.slice(0, 64);
  if (!NODE_PUBLIC_URL) return '';
  try {
    return new URL(NODE_PUBLIC_URL).hostname.slice(0, 64);
  } catch {
    return '';
  }
})();

// Compare without an early exit, so a wrong secret cannot be guessed byte by
// byte from response times.
export function nodeSecretMatches(header: string | string[] | undefined): boolean {
  if (NODE_SECRET.length < 16) return false;
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string' || value.length !== NODE_SECRET.length) return false;
  let diff = 0;
  for (let i = 0; i < NODE_SECRET.length; i += 1) {
    diff |= value.charCodeAt(i) ^ NODE_SECRET.charCodeAt(i);
  }
  return diff === 0;
}

// True when this process may place matches on game servers.
export function canPlaceRooms(): boolean {
  return NODE_ROLE === 'main' && NODE_SECRET.length >= 16;
}

export function liveGameNodes(now: number = Date.now()): LiveNodeRow[] {
  try {
    return listLiveNodes(NODE_ID, now);
  } catch {
    return []; // a store hiccup must not break the lobby
  }
}

// The capacity the main server may fill on a machine: a console override wins
// over what the machine reports about itself (LINED_NODE_CAPACITY).
export function nodeCapacity(node: Pick<LiveNodeRow, 'capacity' | 'capacityOverride'>): number {
  return node.capacityOverride ?? node.capacity;
}

// Most free slots first, then the fewest players.
export function pickGameNode(nodes: LiveNodeRow[]): LiveNodeRow | null {
  let best: LiveNodeRow | null = null;
  for (const node of nodes) {
    // A drained machine keeps its live matches; new ones go elsewhere.
    if (node.draining) continue;
    if (nodeCapacity(node) - node.players <= 0) continue;
    if (!best) {
      best = node;
      continue;
    }
    const free = nodeCapacity(node) - node.players;
    const bestFree = nodeCapacity(best) - best.players;
    if (free > bestFree || (free === bestFree && node.players < best.players)) best = node;
  }
  return best;
}

export type RoomRequest = {
  name?: string;
  mapId?: string;
  mode?: string;
  isPublic?: boolean;
  capacity?: number;
};

export type RoomReply = {
  roomId: string;
  mapId: string;
  mode: string;
};

// Ask one game server to create a room. Null when it does not answer in time.
export async function requestRoomOn(
  node: LiveNodeRow,
  request: RoomRequest,
): Promise<RoomReply | null> {
  try {
    const res = await fetch(`${node.url}/api/node/room`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-lined-node-secret': NODE_SECRET,
      },
      body: JSON.stringify(request),
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<RoomReply>;
    if (
      typeof data.roomId !== 'string' ||
      typeof data.mapId !== 'string' ||
      typeof data.mode !== 'string'
    ) {
      return null;
    }
    return { roomId: data.roomId, mapId: data.mapId, mode: data.mode };
  } catch {
    return null; // timeout, DNS or TLS: the caller falls back to a local room
  }
}

// A game server reports players and rooms so the main server can pick a machine.
// No-op unless this process is a game server with a public origin.
export function startNodeHeartbeat(load: () => { players: number; rooms: number }): void {
  if (NODE_ROLE !== 'game' || !NODE_ID || !NODE_PUBLIC_URL) return;
  const beat = () => {
    let current = { players: 0, rooms: 0 };
    try {
      current = load();
    } catch {
      // keep zeros for this beat
    }
    try {
      heartbeatNode({
        nodeId: NODE_ID,
        url: NODE_PUBLIC_URL,
        players: current.players,
        rooms: current.rooms,
        capacity: NODE_CAPACITY,
      });
    } catch {
      // the next beat retries
    }
  };
  beat();
  const timer = setInterval(beat, 5000);
  timer.unref?.();
}
