// Auswertung der OSM-Tags eines Weges für eine Fahrtrichtung.

/** Befahrbare Straßenklassen und ihr Rang (für die Vorfahrt). */
export const RANK = {
  motorway: 9, trunk: 8, primary: 7, secondary: 6, tertiary: 5,
  motorway_link: 4, trunk_link: 4, primary_link: 4, secondary_link: 4, tertiary_link: 4,
  unclassified: 3, residential: 3, living_street: 1, service: 0,
};

const ZONE_SPEED = { 'DE:urban': 50, 'DE:rural': 100, 'DE:motorway': 130, 'DE:living_street': 7, 'DE:bicycle_road': 30, walk: 7, none: 130 };
const TURN = {
  left: 'left', slight_left: 'left', sharp_left: 'left',
  right: 'right', slight_right: 'right', sharp_right: 'right',
  through: 'through', reverse: 'uturn', merge_to_left: 'through', merge_to_right: 'through',
};

export function isDrivable(tags, { includeService = false } = {}) {
  if (!tags || !(tags.highway in RANK) || tags.area === 'yes') return false;
  if (tags.highway === 'service' && !includeService) return false;
  const access = tags.motorcar ?? tags.motor_vehicle ?? tags.vehicle ?? tags.access;
  return !['no', 'private', 'agricultural', 'forestry', 'emergency'].includes(access);
}

/** 1 = nur vorwärts, -1 = nur rückwärts, 0 = beide Richtungen. */
export function onewayOf(tags) {
  const v = tags['oneway:motor_vehicle'] ?? tags.oneway;
  if (['yes', '1', 'true'].includes(v)) return 1;
  if (['-1', 'reverse'].includes(v)) return -1;
  if (v === 'no') return 0;
  return tags.junction === 'roundabout' || tags.junction === 'circular' || tags.highway === 'motorway' ? 1 : 0;
}

export function parseSpeed(v) {
  if (v == null) return null;
  if (v in ZONE_SPEED) return ZONE_SPEED[v];
  const zone = /^DE:(?:zone:?)?(\d+)$/.exec(v);
  if (zone) return +zone[1];
  const m = /^(\d+(?:\.\d+)?)\s*(mph)?$/.exec(v);
  return m ? Math.round(+m[1] * (m[2] ? 1.609344 : 1)) : null;
}

const count = (v) => (/^\d+$/.test(v ?? '') && +v > 0 ? +v : null);
const splitLanes = (v) => (v == null ? null : v.split('|').map((s) => s.trim()));

/** Wert eines Tags, das nach Richtung getrennt sein kann. */
function directional(tags, key, dir, oneway) {
  return tags[`${key}:${dir}`] ?? (oneway ? tags[key] : undefined);
}

/**
 * Eigenschaften einer Fahrtrichtung.
 * dir: 'forward' | 'backward' relativ zur Zeichenrichtung des OSM-Weges.
 * Alle Spurlisten sind von rechts nach links geordnet (Index 0 = ganz rechts).
 */
export function directionAttributes(tags, dir) {
  const oneway = onewayOf(tags);
  if ((oneway === 1 && dir === 'backward') || (oneway === -1 && dir === 'forward')) return null;
  const estimated = [];
  const other = dir === 'forward' ? 'backward' : 'forward';
  const get = (key) => splitLanes(directional(tags, key, dir, oneway !== 0));

  // Anzahl laut Tags
  let lanes = count(tags[`lanes:${dir}`]);
  const total = count(tags.lanes);
  if (lanes == null && total != null) {
    if (oneway) lanes = total;
    else {
      const both = count(tags['lanes:both_ways']) ?? 0;
      const opp = count(tags[`lanes:${other}`]) ?? splitLanes(tags[`turn:lanes:${other}`])?.length;
      const rest = total - both - (opp ?? 0);
      if (opp != null && rest > 0) lanes = rest;
      else {
        const share = (total - both) / 2;
        lanes = Math.max(1, dir === 'forward' ? Math.ceil(share) : Math.floor(share));
        if (!Number.isInteger(share)) estimated.push('lanes');
      }
    }
  }

  // Spurgenaue Tags sind detaillierter als die reine Anzahl
  const turn = get('turn:lanes');
  const access = get('motor_vehicle:lanes') ?? get('vehicle:lanes') ?? get('access:lanes');
  const bus = get('bus:lanes') ?? get('psv:lanes');
  const bike = get('bicycle:lanes');
  const detailed = turn?.length ?? access?.length ?? bus?.length ?? null;
  const n = detailed ?? lanes;
  let turns = null, laneAccess = null;
  if (n != null && detailed != null) {
    const kept = [];
    for (let i = 0; i < n; i++) {
      const isBus = bus?.length === n && ['designated', 'yes'].includes(bus[i]);
      const closed = access?.length === n && access[i] === 'no';
      // Radfahrstreifen: gesperrt für Kfz oder in "lanes" nicht mitgezählt
      const isBike = lanes != null && n > lanes && bike?.length === n && bike[i] === 'designated';
      if ((closed || isBike) && !isBus) continue;
      const busOnly = isBus && (closed || bus[i] === 'designated');
      kept.push({ access: busOnly ? 'bus' : 'all', turns: turn ? parseTurns(turn[i]) : null });
    }
    kept.reverse();
    if (kept.length) {
      if (lanes != null && kept.length !== lanes && !estimated.includes('lanes')) estimated.push('lanes');
      if (lanes != null && kept.length === lanes) estimated.length = 0;
      lanes = kept.length;
      laneAccess = kept.map((k) => k.access);
      if (turn) turns = kept.map((k) => k.turns);
    }
  }
  if (lanes == null) {
    lanes = ['motorway', 'trunk'].includes(tags.highway) ? 2 : 1;
    estimated.push('lanes');
  }
  laneAccess ??= Array(lanes).fill('all');

  // Tempolimit
  let speedKmh = parseSpeed(tags[`maxspeed:${dir}`]) ?? parseSpeed(tags.maxspeed)
    ?? parseSpeed(tags['maxspeed:type']) ?? parseSpeed(tags['source:maxspeed']) ?? parseSpeed(tags['zone:maxspeed']);
  if (speedKmh == null) {
    speedKmh = tags.highway === 'living_street' ? 7 : tags.highway === 'motorway' ? 130 : 50;
    estimated.push('speedKmh');
  }
  return { lanes, laneAccess, turns, speedKmh, speedConditional: tags['maxspeed:conditional'] ?? null, estimated };
}

function parseTurns(v) {
  const list = (v ?? '').split(';').map((t) => TURN[t.trim()]).filter(Boolean);
  return [...new Set(list)];
}
