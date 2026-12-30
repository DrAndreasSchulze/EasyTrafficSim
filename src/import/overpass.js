// Lädt OSM-Rohdaten über die Overpass-API (im Browser und in Node).
import { overpassQuery } from './region.js';

export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

export async function fetchOsm(region, { url = OVERPASS_URL, fetchFn = fetch } = {}) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (typeof window === 'undefined') headers['User-Agent'] = 'EasyTrafficSim/0.1';
  const res = await fetchFn(url, { method: 'POST', headers, body: new URLSearchParams({ data: overpassQuery(region) }) });
  if (res.status === 429 || res.status === 504) throw new Error('Der Kartendienst ist gerade ausgelastet. Bitte in ein paar Minuten erneut versuchen.');
  if (!res.ok) throw new Error(`Der Kartendienst antwortet mit Fehler ${res.status}.`);
  const data = await res.json();
  if (data.remark?.includes('error')) throw new Error(`Der Kartendienst meldet: ${data.remark}`);
  return data;
}
