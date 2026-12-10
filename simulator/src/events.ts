// Protocol events (REQUIREMENTS.md, "Протокол"). Written from the brief, not imported from the
// app: the simulator only speaks HTTP. The simulator always uses string IDs.

export interface RaceEvent {
  type: 'race';
  race_id: string;
  release_at: string;
  entries: { ring: string; loft_id: string }[];
  distances_m: Record<string, number>;
}

export interface ArrivalEvent {
  type: 'arrival';
  timer_id: string;
  seq: number;
  race_id: string;
  ring: string;
  clock: string;
}

export interface PowerOnEvent {
  type: 'power_on';
  timer_id: string;
  seq: number;
  clock: string;
}

export interface ClockCheckEvent {
  type: 'clock_check';
  timer_id: string;
  seq: number;
  clock: string;
  true_time: string;
}

export interface RingReplacedEvent {
  type: 'ring_replaced';
  old_ring: string;
  new_ring: string;
}

export type TimerEvent = ArrivalEvent | PowerOnEvent | ClockCheckEvent;
export type SimEvent = RaceEvent | TimerEvent | RingReplacedEvent;

/** What the simulator needs to know about an event once the app has accepted it. */
export type SendMeta =
  | { kind: 'race'; raceId: string }
  | { kind: 'ring'; oldRing: string; newRing: string }
  | {
      kind: 'timer';
      type: TimerEvent['type'];
      timerId: string;
      seq: number;
      segment: number;
      /** True time at which the timer recorded it. */
      recordedMs: number;
    };

/** One planned POST /events. */
export interface Send {
  /** Simulated time (epoch ms) at which it is POSTed. */
  at: number;
  event: SimEvent;
  meta: SendMeta;
  /** True for the second copy of a duplicated event. */
  copy: boolean;
}

/** `${timerId}#${seq}`: the identity of a timer event (brief: (timer_id, seq) is unique). */
export function timerKey(timerId: string, seq: number): string {
  return `${timerId}#${seq}`;
}

/** `${timerId}#s${segment}`: one clock segment of a timer (A-CLK-2). */
export function segmentKey(timerId: string, segment: number): string {
  return `${timerId}#s${segment}`;
}
