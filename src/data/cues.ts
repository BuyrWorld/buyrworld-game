// @ts-nocheck
// Buyable pool cues. Each gives a real, felt edge across four stats — like the ranked
// cues in a proper pool game: Force (power), Aim (guideline length + a cushion reflection
// at the top tiers), Spin (how much english you can apply), and Time (shot-clock bonus).
// Pure/testable; the shop UI, guideline and effects live in main.ts.

export interface Cue {
  id: string; n: string; ic: string;
  cost: number;      // coins (0 = starter)
  power: number;     // launch-velocity multiplier (Force)
  aim: number;       // object-projection length multiplier (legacy; kept for the ghost arrow)
  guide: number;     // main guideline length in px before it stops/reflects (Aim)
  spin: number;      // max english fraction 0..1 the cue can apply (Spin)
  time: number;      // extra shot-clock seconds (Time)
  reflect: boolean;  // guideline bounces off the first cushion (top-tier Aim)
  ds: string;
}

export const CUES: Cue[] = [
  { id: 'house',  n: 'House Cue',   ic: '🎱', cost: 0,    power: 1.00, aim: 1.0, guide: 130, spin: 0.30, time: 0,  reflect: false, ds: 'The pub cue — chalked and ready. Short aim line, a touch of spin.' },
  { id: 'oak',    n: 'Oak Cue',     ic: '🪵', cost: 450,  power: 1.05, aim: 1.4, guide: 220, spin: 0.55, time: 3,  reflect: false, ds: 'More power, a longer aim line and steadier english.' },
  { id: 'ash',    n: 'Ash Pro',     ic: '✨', cost: 1600, power: 1.09, aim: 1.8, guide: 320, spin: 0.75, time: 5,  reflect: true,  ds: 'Tour-grade shaft — long guideline that banks off the rail.' },
  { id: 'master', n: 'Master Cue',  ic: '🏆', cost: 5200, power: 1.13, aim: 2.2, guide: 460, spin: 0.90, time: 8,  reflect: true,  ds: 'Full-table guideline, heavy english, generous clock.' },
  { id: 'frost',  n: 'Frost Legend',ic: '❄️', cost: 14000,power: 1.18, aim: 2.6, guide: 600, spin: 1.00, time: 12, reflect: true,  ds: "Featherstone's finest — maximum force, spin and a full-table banking line." },
];

export function cueById(id){ return CUES.find(c => c.id === id) || CUES[0]; }
export function cuePower(id){ return cueById(id).power; }
export function cueAim(id){ return cueById(id).aim; }
export function cueGuide(id){ return cueById(id).guide; }
export function cueSpin(id){ return cueById(id).spin; }
export function cueTime(id){ return cueById(id).time; }
export function cueReflect(id){ return !!cueById(id).reflect; }
export function cueOwned(owned, id){ return id === 'house' || (Array.isArray(owned) && owned.includes(id)); }
export function canBuyCue(coins, owned, id){
  const c = cueById(id);
  return !cueOwned(owned, id) && coins >= c.cost;
}
// 0..1 fill for a stat bar in the shop, normalised across the range of all cues.
export function cueStatPct(stat, id){
  const vals = CUES.map(c => c[stat] || 0);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const v = cueById(id)[stat] || 0;
  return hi > lo ? Math.round(((v - lo) / (hi - lo)) * 100) : 100;
}
