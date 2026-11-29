import type { ComboMilestone } from "./types";

export const COMBO_MILESTONES: Record<ComboMilestone, string> = {
  3: "Nice!",
  5: "Great Combo!",
  10: "Amazing!",
  20: "Unstoppable!",
};

const MILESTONE_ORDER: readonly ComboMilestone[] = [3, 5, 10, 20];

export interface SessionStreakState {
  streak: number;
  bestStreak: number;
  lastAnsweredKey: string | null;
  triggeredMilestones: ComboMilestone[];
  sequence: number;
}

export interface StreakOutcomeResult {
  nextState: SessionStreakState;
  milestone: ComboMilestone | null;
  label: string | null;
  eventId: string | null;
}

export function createInitialStreakState(): SessionStreakState {
  return {
    streak: 0,
    bestStreak: 0,
    lastAnsweredKey: null,
    triggeredMilestones: [],
    sequence: 0,
  };
}

/**
 * Pure, deterministic session-only streak tracker.
 * Deduplicates rapid duplicate clicks or React re-renders via `key`.
 * Never modifies exam scores or database state.
 */
export function recordStreakOutcome(
  state: SessionStreakState,
  key: string,
  isCorrect: boolean,
): StreakOutcomeResult {
  if (!key || state.lastAnsweredKey === key) {
    return {
      nextState: state,
      milestone: null,
      label: null,
      eventId: null,
    };
  }

  if (!isCorrect) {
    return {
      nextState: {
        streak: 0,
        bestStreak: state.bestStreak,
        lastAnsweredKey: key,
        triggeredMilestones: [],
        sequence: state.sequence + 1,
      },
      milestone: null,
      label: null,
      eventId: null,
    };
  }

  const nextStreak = state.streak + 1;
  const nextBest = Math.max(state.bestStreak, nextStreak);
  const nextSeq = state.sequence + 1;

  const matchedMilestone =
    MILESTONE_ORDER.find(
      (m) => m === nextStreak && !state.triggeredMilestones.includes(m),
    ) ?? null;

  const nextTriggered = matchedMilestone
    ? [...state.triggeredMilestones, matchedMilestone]
    : state.triggeredMilestones;

  return {
    nextState: {
      streak: nextStreak,
      bestStreak: nextBest,
      lastAnsweredKey: key,
      triggeredMilestones: nextTriggered,
      sequence: nextSeq,
    },
    milestone: matchedMilestone,
    label: matchedMilestone ? COMBO_MILESTONES[matchedMilestone] : null,
    eventId: matchedMilestone ? `combo:${nextSeq}:${matchedMilestone}` : null,
  };
}
