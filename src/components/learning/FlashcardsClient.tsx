"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Keyboard,
  Maximize2,
  Minimize2,
  Pencil,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  Star,
  Volume2,
  VolumeX,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { MediaGallery } from "@/components/media/MediaGallery";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { detectSpeechLanguage } from "@/lib/audio/tts";
import { useI18n } from "@/lib/i18n";
import { useUserPreferences } from "@/lib/preferences";
import {
  createStudySession,
  deleteCheckpoint,
  isInteractiveControlTarget,
  isSafeDisplayImageUrl,
  listCheckpoints,
  recordStudySessionAnswer,
  updateStudySession,
  upsertCheckpoint,
  upsertCheckpointKeepalive,
  upsertQuestionProgress,
} from "@/lib/learning/api-client";
import {
  clearLocalCheckpoint,
  loadLocalCheckpoint,
  makeCheckpointSessionKey,
  pickNewestCheckpoint,
  reconcileCheckpointQuestions,
  saveLocalCheckpoint,
} from "@/lib/learning/checkpoints";
import {
  projectQuestionToFlashcard,
  type ProjectedFlashcard,
} from "@/lib/learning/flashcard-projection";
import { attachmentToDisplayItem } from "@/lib/learning/media-helpers";
import { createSeededRng, fisherYatesShuffle } from "@/lib/learning/shuffle";
import { calculateNextReview } from "@/lib/learning/sm2";
import { invalidateLearningCaches } from "@/lib/query-keys";
import { shouldIgnoreShortcutEvent } from "@/lib/ui/shortcuts";
import type { SelfRating } from "@/types/domain";
import { cn, formatDuration } from "@/lib/utils";
import { ContextualQuestionEditorModal } from "./ContextualQuestionEditorModal";
import { FocusModeShell } from "./FocusModeShell";
import { lText } from "./learning-copy";
import styles from "./study-player.module.css";
import { QuestionNotesAndReportBar } from "./QuestionNotesAndReportBar";
import { ResetProgressDialog } from "./ResetProgressDialog";
import { ResumeSessionBanner } from "./ResumeSessionBanner";
import { SafeRichText } from "./SafeRichText";
import {
  StudyEmptyState,
  StudyErrorState,
  StudyLoadingSkeleton,
  useAuthenticatedUserId,
  useStudySetBundle,
} from "./useStudySetBundle";

interface FlashcardsClientProps {
  setId: string;
}

function subscribeReducedMotion(callback: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
  mql.addEventListener("change", callback);
  return () => mql.removeEventListener("change", callback);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function getReducedMotionServerSnapshot(): boolean {
  return false;
}

export function FlashcardsClient({ setId }: FlashcardsClientProps) {
  const { locale, t } = useI18n();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const isFreshLaunch = searchParams.get("fresh") === "1";
  const { preferences, playFeedbackSound } = useUserPreferences();
  const authenticatedUserId = useAuthenticatedUserId();
  const flashcardsPrefs = preferences.mode_preferences?.flashcards;
  const showHints = flashcardsPrefs?.show_hints !== false;
  const showKeyboardHints =
    flashcardsPrefs?.show_keyboard_hints !== false &&
    preferences.mode_preferences?.shortcuts?.show_hints !== false;
  const shortcutsEnabled =
    preferences.mode_preferences?.shortcuts?.enabled !== false;

  const systemReducedMotion = React.useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    getReducedMotionServerSnapshot,
  );
  const prefersReducedMotion =
    systemReducedMotion || preferences.reduced_motion;
  const {
    data: bundle,
    isLoading,
    isError,
    error,
    refetch,
    canEdit,
    toggleStar,
    updateLocalProgress,
    updateLocalQuestion,
  } = useStudySetBundle(setId);

  const [selectedChapter, setSelectedChapter] = React.useState<string>("all");
  const [starredOnly, setStarredOnly] = React.useState(false);
  const [starredFilterSnapshot, setStarredFilterSnapshot] =
    React.useState<Set<string> | null>(null);
  const [isShuffled, setIsShuffled] = React.useState<boolean>(
    () => preferences.default_shuffle_questions,
  );
  const [swapSides, setSwapSides] = React.useState<boolean>(
    () => flashcardsPrefs?.start_side === "back",
  );
  const [reviewSubsetIds, setReviewSubsetIds] = React.useState<string[] | null>(
    null,
  );
  const [shuffleSeed, setShuffleSeed] = React.useState(1);

  const syncedPrefsRef = React.useRef(false);
  React.useEffect(() => {
    if (syncedPrefsRef.current) return;
    syncedPrefsRef.current = true;
    setIsShuffled(preferences.default_shuffle_questions);
    setSwapSides(flashcardsPrefs?.start_side === "back");
  }, [flashcardsPrefs?.start_side, preferences.default_shuffle_questions]);

  const [currentIndex, setCurrentIndex] = React.useState(0);
  const [isFlipped, setIsFlipped] = React.useState(false);
  const [cardDirection, setCardDirection] = React.useState<"next" | "previous">("next");
  const faceRef = React.useRef<HTMLDivElement>(null);
  const flipAnimation = React.useRef<Animation | null>(null);
  const touchStart = React.useRef<{ x: number; y: number; id: number } | null>(null);
  const swiped = React.useRef(false);
  const [knownIds, setKnownIds] = React.useState<Set<string>>(new Set());
  const [unknownIds, setUnknownIds] = React.useState<Set<string>>(new Set());
  const [isCompleted, setIsCompleted] = React.useState(false);
  const [completedDurationSeconds, setCompletedDurationSeconds] =
    React.useState(1);
  const [isFallbackFullscreen, setIsFallbackFullscreen] = React.useState(false);
  const [isNativeFullscreen, setIsNativeFullscreen] = React.useState(false);
  const [isSpeaking, setIsSpeaking] = React.useState(false);
  const [resetDialogOpen, setResetDialogOpen] = React.useState(false);
  const [editingQuestionId, setEditingQuestionId] = React.useState<string | null>(
    null,
  );
  const [pendingResume, setPendingResume] = React.useState<{
    source: "remote" | "local";
    currentIndex: number;
    totalItems: number;
    progressPercent: number;
    updatedAt: string | null;
    removedCount: number;
    knownIds: string[];
    unknownIds: string[];
  } | null>(null);
  const checkpointCheckedRef = React.useRef<string | null>(null);
  const sessionKey = React.useMemo(
    () => makeCheckpointSessionKey("flashcards", setId, selectedChapter),
    [selectedChapter, setId],
  );
  const ttsSupported = React.useSyncExternalStore(
    () => () => {},
    () =>
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      typeof SpeechSynthesisUtterance !== "undefined",
    () => false,
  );

  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const sessionIdRef = React.useRef<string | null>(null);
  const sessionStartRef = React.useRef<number>(0);
  const cardShownAtRef = React.useRef<number>(0);
  const localCheckpointTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pendingLocalCheckpointRef = React.useRef<Parameters<
    typeof saveLocalCheckpoint
  >[0] | null>(null);

  React.useEffect(() => {
    sessionStartRef.current = Date.now();
    cardShownAtRef.current = Date.now();
  }, []);

  React.useEffect(() => {
    return () => {
      if (localCheckpointTimerRef.current) {
        clearTimeout(localCheckpointTimerRef.current);
        localCheckpointTimerRef.current = null;
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  React.useEffect(() => {
    const handleFsChange = () => {
      setIsNativeFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", handleFsChange);
    return () => document.removeEventListener("fullscreenchange", handleFsChange);
  }, []);

  // Pure chunk-based deterministic shuffle (50/page) so background Pages 2..N append cleanly without reshuffling Card 1 (V32-015)
  const bundleQuestions = bundle?.questions;
  const cards = React.useMemo<ProjectedFlashcard[]>(() => {
    if (!bundleQuestions) return [];
    let filtered = bundleQuestions;

    if (reviewSubsetIds) {
      const idSet = new Set(reviewSubsetIds);
      filtered = filtered.filter((q) => idSet.has(q.id));
    } else {
      if (selectedChapter !== "all") {
        filtered = filtered.filter(
          (q) => (q.chapter?.trim() || "") === selectedChapter,
        );
      }
      if (starredOnly && starredFilterSnapshot) {
        filtered = filtered.filter((q) => starredFilterSnapshot.has(q.id));
      }
    }

    const projected = filtered.map(projectQuestionToFlashcard);
    if (!isShuffled) {
      return projected;
    }

    const CHUNK_SIZE = 50;
    const out: ProjectedFlashcard[] = [];
    for (let offset = 0; offset < projected.length; offset += CHUNK_SIZE) {
      const chunkIdx = Math.floor(offset / CHUNK_SIZE);
      const chunk = projected.slice(offset, offset + CHUNK_SIZE);
      const rng = createSeededRng(
        `${setId}:${selectedChapter}:${starredOnly}:${shuffleSeed}:c${chunkIdx}`,
      );
      out.push(...fisherYatesShuffle(chunk, rng));
    }
    return out;
  }, [
    bundleQuestions,
    isShuffled,
    reviewSubsetIds,
    selectedChapter,
    setId,
    shuffleSeed,
    starredFilterSnapshot,
    starredOnly,
  ]);

  // Ensure session exists once per deck configuration (never spawns duplicate sessions on rating)
  const studySetIdLoaded = bundle?.studySet.id ?? null;
  React.useEffect(() => {
    if (!studySetIdLoaded || cards.length === 0 || sessionIdRef.current) return;
    let active = true;
    createStudySession({
      study_set_id: setId,
      mode: "flashcards",
      config: {
        chapter: selectedChapter,
        starredOnly,
        shuffled: isShuffled,
        swapSides,
      },
      total_items: cards.length,
    })
      .then((session) => {
        if (active) {
          sessionIdRef.current = session.id;
        }
      })
      .catch(() => {
        // Non-blocking: still allow studying even if offline/unconfigured
      });
    return () => {
      active = false;
    };
  }, [
    cards.length,
    isShuffled,
    selectedChapter,
    setId,
    starredOnly,
    studySetIdLoaded,
    swapSides,
  ]);

  const safeIndex = Math.min(currentIndex, Math.max(0, cards.length - 1));
  const activeCard = cards[safeIndex] ?? null;

  const stopSpeech = React.useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  }, []);

  const handleSpeak = React.useCallback(
    (text: string) => {
      if (!ttsSupported || !text.trim()) return;
      stopSpeech();
      try {
        const utterance = new SpeechSynthesisUtterance(text);
        const fallbackLang =
          bundle?.studySet.source_language === "en" ? "en-US" : "vi-VN";
        utterance.lang = detectSpeechLanguage(text, fallbackLang);
        utterance.onend = () => setIsSpeaking(false);
        utterance.onerror = () => setIsSpeaking(false);
        setIsSpeaking(true);
        window.speechSynthesis.speak(utterance);
      } catch {
        setIsSpeaking(false);
      }
    },
    [ttsSupported, stopSpeech, bundle],
  );

  // Respect mode_preferences.flashcards.auto_play_audio on card change (V32-025 FUNC-14)
  React.useEffect(() => {
    if (
      !flashcardsPrefs?.auto_play_audio ||
      !activeCard ||
      isCompleted ||
      isFlipped
    ) {
      return;
    }
    const textToSpeak = swapSides ? activeCard.backText : activeCard.frontText;
    if (!textToSpeak?.trim()) return;
    const timer = window.setTimeout(() => {
      handleSpeak(textToSpeak);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    activeCard,
    flashcardsPrefs?.auto_play_audio,
    handleSpeak,
    isCompleted,
    isFlipped,
    swapSides,
  ]);

  const toggleFullscreen = React.useCallback(async () => {
    const el = containerRef.current;
    if (typeof document !== "undefined" && document.fullscreenEnabled && el) {
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen();
        } else {
          await el.requestFullscreen();
        }
        return;
      } catch {
        // Fallback below
      }
    }
    setIsFallbackFullscreen((prev) => !prev);
  }, []);

  const resetDeckState = React.useCallback((subset: string[] | null = null) => {
    stopSpeech();
    setReviewSubsetIds(subset);
    setCurrentIndex(0);
    setIsFlipped(false);
    setKnownIds(new Set());
    setUnknownIds(new Set());
    setIsCompleted(false);
    setPendingResume(null);
    sessionStartRef.current = Date.now();
    cardShownAtRef.current = Date.now();
    sessionIdRef.current = null;
    if (localCheckpointTimerRef.current) {
      clearTimeout(localCheckpointTimerRef.current);
      localCheckpointTimerRef.current = null;
    }
    pendingLocalCheckpointRef.current = null;
    if (authenticatedUserId) {
      clearLocalCheckpoint(authenticatedUserId, sessionKey);
    }
    void deleteCheckpoint({ sessionKey }).catch(() => {});
  }, [authenticatedUserId, sessionKey, stopSpeech]);

  const persistFlashcardCheckpoint = React.useCallback(
    (
      nextIndex: number,
      nextKnown: Set<string>,
      nextUnknown: Set<string>,
      completed: boolean,
      keepalive: boolean = false,
    ) => {
      if (!bundle || cards.length === 0) return;
      if (completed) {
        if (localCheckpointTimerRef.current) {
          clearTimeout(localCheckpointTimerRef.current);
          localCheckpointTimerRef.current = null;
        }
        pendingLocalCheckpointRef.current = null;
        if (authenticatedUserId) {
          clearLocalCheckpoint(authenticatedUserId, sessionKey);
        }
        void deleteCheckpoint({ sessionKey }).catch(() => {});
        return;
      }
      const answeredCount = nextKnown.size + nextUnknown.size;
      const pct = Math.min(
        99,
        Math.max(
          answeredCount > 0 || nextIndex > 0 ? 1 : 0,
          Math.round((Math.max(answeredCount, nextIndex) / cards.length) * 100),
        ),
      );
      const stateJson = {
        cardIds: cards.map((c) => c.questionId),
        knownIds: Array.from(nextKnown),
        unknownIds: Array.from(nextUnknown),
      };
      if (authenticatedUserId) {
        const localEnvelope = {
          version: 1 as const,
          userId: authenticatedUserId,
          studySetId: setId,
          mode: "flashcards" as const,
          sessionKey,
          currentIndex: nextIndex,
          totalItems: cards.length,
          progressPercent: pct,
          stateJson,
          committedEventKeys: [],
          updatedAt: new Date().toISOString(),
        };
        if (keepalive) {
          if (localCheckpointTimerRef.current) {
            clearTimeout(localCheckpointTimerRef.current);
            localCheckpointTimerRef.current = null;
          }
          pendingLocalCheckpointRef.current = null;
          saveLocalCheckpoint(localEnvelope);
        } else {
          pendingLocalCheckpointRef.current = localEnvelope;
          if (!localCheckpointTimerRef.current) {
            localCheckpointTimerRef.current = setTimeout(() => {
              localCheckpointTimerRef.current = null;
              const pending = pendingLocalCheckpointRef.current;
              pendingLocalCheckpointRef.current = null;
              if (pending) {
                saveLocalCheckpoint(pending);
              }
            }, 150);
          }
        }
      }
      const remotePayload = {
        study_set_id: setId,
        mode: "flashcards" as const,
        session_key: sessionKey,
        state_json: stateJson,
        progress_percent: pct,
        current_index: nextIndex,
        total_items: cards.length,
      };
      if (keepalive) {
        upsertCheckpointKeepalive(remotePayload);
      } else {
        void upsertCheckpoint(remotePayload).catch(() => {});
      }
    },
    [authenticatedUserId, bundle, cards, sessionKey, setId],
  );

  // Flush Flashcards checkpoint synchronously on pagehide / hidden tab (V32-027)
  const latestFlashcardsRef = React.useRef({
    safeIndex: 0,
    knownIds: new Set<string>(),
    unknownIds: new Set<string>(),
    isCompleted: false,
  });
  React.useEffect(() => {
    latestFlashcardsRef.current = {
      safeIndex,
      knownIds,
      unknownIds,
      isCompleted,
    };
  }, [isCompleted, knownIds, safeIndex, unknownIds]);

  React.useEffect(() => {
    const flushNow = () => {
      const snap = latestFlashcardsRef.current;
      if (
        snap.isCompleted ||
        (snap.safeIndex === 0 &&
          snap.knownIds.size === 0 &&
          snap.unknownIds.size === 0)
      ) {
        return;
      }
      persistFlashcardCheckpoint(
        snap.safeIndex,
        snap.knownIds,
        snap.unknownIds,
        false,
        true,
      );
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushNow();
    };
    window.addEventListener("pagehide", flushNow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flushNow);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [persistFlashcardCheckpoint]);

  // Check for resumable Flashcards checkpoint once per (setId, chapter) — keyed by authenticatedUserId (FUNC-17)
  React.useEffect(() => {
    if (!bundle || cards.length === 0) return;
    const key = `${setId}:${selectedChapter}:ready`;
    if (checkpointCheckedRef.current === key) return;
    checkpointCheckedRef.current = key;

    if (isFreshLaunch) {
      if (authenticatedUserId) {
        clearLocalCheckpoint(authenticatedUserId, sessionKey);
      }
      void deleteCheckpoint({ sessionKey }).catch(() => {});
      return;
    }

    const liveIds = new Set(cards.map((c) => c.questionId));
    const localCp = authenticatedUserId
      ? loadLocalCheckpoint(authenticatedUserId, sessionKey)
      : null;
    void listCheckpoints({ studySetId: setId, mode: "flashcards", sessionKey })
      .then((remotes) => {
        const picked = pickNewestCheckpoint(remotes[0] ?? null, localCp);
        if (
          picked.source === "none" ||
          picked.currentIndex <= 0 ||
          picked.progressPercent >= 100
        ) {
          return;
        }
        const st = picked.stateJson as {
          cardIds?: string[];
          knownIds?: string[];
          unknownIds?: string[];
        };
        const rec = reconcileCheckpointQuestions(
          Array.isArray(st.cardIds) ? st.cardIds : cards.map((c) => c.questionId),
          liveIds,
          picked.currentIndex,
        );
        if (rec.validIds.length === 0) return;
        setPendingResume({
          source: picked.source,
          currentIndex: rec.safeIndex,
          totalItems: cards.length,
          progressPercent: picked.progressPercent,
          updatedAt: picked.updatedAt,
          removedCount: rec.removedIds.length,
          knownIds: (st.knownIds ?? []).filter((id) => liveIds.has(id)),
          unknownIds: (st.unknownIds ?? []).filter((id) => liveIds.has(id)),
        });
      })
      .catch(() => {});
  }, [
    authenticatedUserId,
    bundle,
    cards,
    isFreshLaunch,
    selectedChapter,
    sessionKey,
    setId,
  ]);

  const goToIndex = React.useCallback(
    (nextIdx: number) => {
      stopSpeech();
      if (nextIdx < 0) return;
      if (nextIdx >= cards.length) {
        const durationSeconds = Math.max(
          1,
          Math.round((Date.now() - sessionStartRef.current) / 1000),
        );
        setCompletedDurationSeconds(durationSeconds);
        setIsCompleted(true);
        persistFlashcardCheckpoint(safeIndex, knownIds, unknownIds, true);
        if (sessionIdRef.current) {
          updateStudySession(sessionIdRef.current, {
            status: "completed",
            completed_items: knownIds.size + unknownIds.size,
            correct_items: knownIds.size,
            duration_seconds: durationSeconds,
          })
            .then(() => invalidateLearningCaches(queryClient, setId))
            .catch(() => {});
        } else {
          invalidateLearningCaches(queryClient, setId);
        }
        return;
      }
      flipAnimation.current?.cancel();
      setCardDirection(nextIdx < safeIndex ? "previous" : "next");
      setCurrentIndex(nextIdx);
      setIsFlipped(false);
      cardShownAtRef.current = Date.now();
    },
    [
      cards.length,
      knownIds,
      persistFlashcardCheckpoint,
      queryClient,
      safeIndex,
      setId,
      stopSpeech,
      unknownIds,
    ],
  );

  // Synchronous ref lock to block rapid double-click SM-2 duplicate updates on the same card (FUNC-18(5))
  const ratingLockRef = React.useRef<{ cardKey: string; at: number } | null>(
    null,
  );

  const handleRateCard = React.useCallback(
    async (rating: SelfRating) => {
      if (!activeCard || !bundle) return;
      const cardKey = `${safeIndex}:${activeCard.questionId}`;
      const now = Date.now();
      if (
        ratingLockRef.current &&
        ratingLockRef.current.cardKey === cardKey &&
        now - ratingLockRef.current.at < 400
      ) {
        return;
      }
      ratingLockRef.current = { cardKey, at: now };

      const isKnown = rating !== "again";
      const responseTimeMs = Math.max(0, now - cardShownAtRef.current);

      const nextKnown = new Set(knownIds);
      const nextUnknown = new Set(unknownIds);
      if (isKnown) {
        nextKnown.add(activeCard.questionId);
        nextUnknown.delete(activeCard.questionId);
      } else {
        nextUnknown.add(activeCard.questionId);
        nextKnown.delete(activeCard.questionId);
      }
      setKnownIds(nextKnown);
      setUnknownIds(nextUnknown);
      playFeedbackSound(isKnown ? "correct" : "wrong");

      // Deterministic SM-2 progress calculation
      const prevProgress = bundle.progressMap.get(activeCard.questionId);
      const nextSm2 = calculateNextReview(prevProgress, rating);

      // Persist asynchronously without blocking snappy card transitions
      if (sessionIdRef.current) {
        recordStudySessionAnswer(sessionIdRef.current, {
          question_id: activeCard.questionId,
          is_correct: isKnown,
          self_rating: rating,
          response_time_ms: responseTimeMs,
          update_progress: true,
        })
          .then((res) => {
            if (res.progress) updateLocalProgress(res.progress);
          })
          .catch(() => {
            // Fallback to direct progress upsert
            upsertQuestionProgress({
              study_set_id: setId,
              question_id: activeCard.questionId,
              is_correct: isKnown,
              self_rating: rating,
              mastery_level: nextSm2.mastery_level,
              ease_factor: nextSm2.ease_factor,
              interval_days: nextSm2.interval_days,
              repetitions: nextSm2.repetitions,
              next_review_at: nextSm2.next_review_at,
            })
              .then(updateLocalProgress)
              .catch(() => {});
          });
      } else {
        upsertQuestionProgress({
          study_set_id: setId,
          question_id: activeCard.questionId,
          is_correct: isKnown,
          self_rating: rating,
          mastery_level: nextSm2.mastery_level,
          ease_factor: nextSm2.ease_factor,
          interval_days: nextSm2.interval_days,
          repetitions: nextSm2.repetitions,
          next_review_at: nextSm2.next_review_at,
        })
          .then(updateLocalProgress)
          .catch(() => {});
      }

      // Advance to next card or complete
      stopSpeech();
      if (safeIndex + 1 >= cards.length) {
        playFeedbackSound("complete");
        const durationSeconds = Math.max(
          1,
          Math.round((Date.now() - sessionStartRef.current) / 1000),
        );
        setCompletedDurationSeconds(durationSeconds);
        setIsCompleted(true);
        persistFlashcardCheckpoint(safeIndex, nextKnown, nextUnknown, true);
        if (sessionIdRef.current) {
          updateStudySession(sessionIdRef.current, {
            status: "completed",
            completed_items: nextKnown.size + nextUnknown.size,
            correct_items: nextKnown.size,
            duration_seconds: durationSeconds,
          })
            .then(() => invalidateLearningCaches(queryClient, setId))
            .catch(() => {});
        } else {
          invalidateLearningCaches(queryClient, setId);
        }
      } else {
        flipAnimation.current?.cancel();
        setCardDirection("next");
        setCurrentIndex(safeIndex + 1);
        setIsFlipped(false);
        cardShownAtRef.current = Date.now();
        persistFlashcardCheckpoint(safeIndex + 1, nextKnown, nextUnknown, false);
      }
    },
    [
      activeCard,
      bundle,
      cards.length,
      knownIds,
      persistFlashcardCheckpoint,
      playFeedbackSound,
      queryClient,
      safeIndex,
      setId,
      stopSpeech,
      unknownIds,
      updateLocalProgress,
    ],
  );

  const handleFlipToggle = React.useCallback(() => {
    // Stop stale speech cleanly whenever flipping sides!
    stopSpeech();
    playFeedbackSound("flip");
    // When a second flip interrupts the first, pick up the leaf at its painted angle.
    const face = faceRef.current;
    if (face && !prefersReducedMotion && typeof face.animate === "function") {
      const interrupted = flipAnimation.current?.playState === "running";
      const painted = interrupted ? getComputedStyle(face) : null;
      const angle = isFlipped ? -24 : 24;
      const start = painted?.transform ?? `perspective(1050px) rotateY(${angle}deg) scale(.99)`;
      const opacity = painted?.opacity ?? ".64";
      flipAnimation.current?.cancel();
      flipAnimation.current = face.animate([
        { transform: start, opacity },
        { transform: "none", opacity: 1 },
      ], { duration: 340, easing: "cubic-bezier(.16,1,.3,1)" });
    }
    setIsFlipped((prev) => !prev);
  }, [isFlipped, playFeedbackSound, prefersReducedMotion, stopSpeech]);

  const handleStarToggle = React.useCallback(async () => {
    if (!activeCard) return;
    try {
      await toggleStar(activeCard.questionId);
    } catch {
      toast.error(t("common.errorGeneric"));
    }
  }, [activeCard, toggleStar, t]);

  // Global keyboard shortcuts: strictly 1=Again, 2=Hard, 3=Good, 4=Easy (SH-021 + V32-023!)
  const flashcardKeyDownRef = React.useRef<(event: KeyboardEvent) => void>(() => {});
  React.useEffect(() => {
    flashcardKeyDownRef.current = (event: KeyboardEvent) => {
      if (isCompleted || !activeCard || editingQuestionId) return;
      if (shouldIgnoreShortcutEvent(event, { shortcutsEnabled })) return;

      if (event.code === "Space" && !isInteractiveControlTarget(event.target)) {
        event.preventDefault();
        handleFlipToggle();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        if (safeIndex > 0) goToIndex(safeIndex - 1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        goToIndex(safeIndex + 1);
      } else if (event.key === "1") {
        event.preventDefault();
        void handleRateCard("again");
      } else if (event.key === "2") {
        event.preventDefault();
        void handleRateCard("hard");
      } else if (event.key === "3") {
        event.preventDefault();
        void handleRateCard("good");
      } else if (event.key === "4") {
        event.preventDefault();
        void handleRateCard("easy");
      } else if (event.key === "s" || event.key === "S") {
        event.preventDefault();
        void handleStarToggle();
      }
    };
  });

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      flashcardKeyDownRef.current(event);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (isLoading) {
    return (
      <FocusModeShell
        backHref={`/sets/${setId}`}
        studySetId={setId}
        activeMode="flashcards"
        title={t("study.flashcards")}
      >
        <StudyLoadingSkeleton />
      </FocusModeShell>
    );
  }

  if (isError || !bundle) {
    return (
      <FocusModeShell
        backHref={`/sets/${setId}`}
        studySetId={setId}
        activeMode="flashcards"
        title={t("study.flashcards")}
      >
        <StudyErrorState
          message={error instanceof Error ? error.message : undefined}
          onRetry={() => void refetch()}
          backHref={`/sets/${setId}`}
        />
      </FocusModeShell>
    );
  }

  const isStarred = activeCard ? bundle.starredIds.has(activeCard.questionId) : false;
  const frontText = activeCard
    ? swapSides
      ? activeCard.backText
      : activeCard.frontText
    : "";
  const backText = activeCard
    ? swapSides
      ? activeCard.frontText
      : activeCard.backText
    : "";
  const frontImage = activeCard
    ? swapSides
      ? activeCard.backImageUrl
      : activeCard.frontImageUrl
    : null;
  const backImage = activeCard
    ? swapSides
      ? activeCard.frontImageUrl
      : activeCard.backImageUrl
    : null;
  const frontRich = activeCard
    ? swapSides
      ? activeCard.backRich ?? null
      : activeCard.frontRich ?? null
    : null;
  const backRich = activeCard
    ? swapSides
      ? activeCard.frontRich ?? null
      : activeCard.backRich ?? null
    : null;
  const frontAudio = activeCard
    ? swapSides
      ? activeCard.backAudioUrl ?? null
      : activeCard.frontAudioUrl ?? null
    : null;
  const backAudio = activeCard
    ? swapSides
      ? activeCard.frontAudioUrl ?? null
      : activeCard.backAudioUrl ?? null
    : null;
  const frontMedia = activeCard
    ? swapSides
      ? activeCard.backMedia ?? []
      : activeCard.frontMedia ?? []
    : [];
  const backMedia = activeCard
    ? swapSides
      ? activeCard.frontMedia ?? []
      : activeCard.backMedia ?? []
    : [];
  const explanationMedia = activeCard?.explanationMedia ?? [];

  const frontGalleryItems = frontMedia
    .map((m, idx) =>
      attachmentToDisplayItem(
        m,
        lText(locale, "Hình ảnh mặt trước", "Front side illustration"),
        idx,
      ),
    )
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const backGalleryItems = backMedia
    .map((m, idx) =>
      attachmentToDisplayItem(
        m,
        lText(locale, "Hình ảnh mặt sau", "Back side illustration"),
        idx,
      ),
    )
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const explanationGalleryItems = explanationMedia
    .map((m, idx) =>
      attachmentToDisplayItem(
        m,
        lText(locale, "Hình ảnh giải thích", "Explanation illustration"),
        idx,
      ),
    )
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const activeEditingQuestion = editingQuestionId
    ? (bundle.questions.find((q) => q.id === editingQuestionId) ?? null)
    : null;

  const isFullscreenActive = isNativeFullscreen || isFallbackFullscreen;

  return (
    <div
      ref={containerRef}
      data-reduced-motion={prefersReducedMotion}
      className={cn(
        styles.deck,
        isFallbackFullscreen && "fixed inset-0 z-50 overflow-y-auto bg-background",
      )}
    >
      <FocusModeShell
        backHref={`/sets/${setId}`}
        studySetId={setId}
        activeMode="flashcards"
        title={bundle.studySet.title}
        subtitle={lText(locale, "Thẻ ghi nhớ", "Flashcards")}
        progressCurrent={cards.length > 0 ? Math.min(safeIndex + 1, cards.length) : 0}
        progressTotal={cards.length}
        headerRight={
          <div className="flex items-center gap-1.5">
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="min-h-11 min-w-11"
                  aria-label={t("study.keyboardShortcuts")}
                >
                  <Keyboard className="size-4" aria-hidden="true" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 space-y-2 text-xs">
                <p className="font-semibold text-foreground">
                  {t("study.keyboardShortcuts")}
                </p>
                <ul className="space-y-1.5 text-muted-foreground">
                  <li className="flex justify-between">
                    <span>{t("study.flipCard")}</span>
                    <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-foreground">
                      Space
                    </kbd>
                  </li>
                  <li className="flex justify-between">
                    <span>{lText(locale, "Lại (Chưa thuộc)", "Again")}</span>
                    <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-foreground">
                      1
                    </kbd>
                  </li>
                  <li className="flex justify-between">
                    <span>{lText(locale, "Khó", "Hard")}</span>
                    <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-foreground">
                      2
                    </kbd>
                  </li>
                  <li className="flex justify-between">
                    <span>{lText(locale, "Tốt", "Good")}</span>
                    <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-foreground">
                      3
                    </kbd>
                  </li>
                  <li className="flex justify-between">
                    <span>{lText(locale, "Dễ", "Easy")}</span>
                    <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-foreground">
                      4
                    </kbd>
                  </li>
                  <li className="flex justify-between">
                    <span>{lText(locale, "Thẻ trước / tiếp", "Prev / Next")}</span>
                    <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-foreground">
                      ← / →
                    </kbd>
                  </li>
                  <li className="flex justify-between">
                    <span>{t("study.starQuestion")}</span>
                    <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-foreground">
                      S
                    </kbd>
                  </li>
                </ul>
              </PopoverContent>
            </Popover>

            <Button
              variant="ghost"
              size="icon"
              className="min-h-11 min-w-11"
              onClick={() => void toggleFullscreen()}
              aria-label={
                isFullscreenActive
                  ? lText(locale, "Thoát toàn màn hình", "Exit fullscreen")
                  : lText(locale, "Toàn màn hình", "Enter fullscreen")
              }
            >
              {isFullscreenActive ? (
                <Minimize2 className="size-4" aria-hidden="true" />
              ) : (
                <Maximize2 className="size-4" aria-hidden="true" />
              )}
            </Button>
          </div>
        }
      >
        {/* Resumable Checkpoint Banner */}
        {!isFreshLaunch && pendingResume ? (
          <div className="mx-auto mb-4 w-full max-w-3xl">
            <ResumeSessionBanner
              modeLabel={lText(locale, "Thẻ ghi nhớ (Flashcards)", "Flashcards")}
              currentIndex={pendingResume.currentIndex}
              totalItems={pendingResume.totalItems}
              progressPercent={pendingResume.progressPercent}
              updatedAt={pendingResume.updatedAt}
              source={pendingResume.source}
              removedQuestionsCount={pendingResume.removedCount}
              onContinue={() => {
                setCurrentIndex(pendingResume.currentIndex);
                setKnownIds(new Set(pendingResume.knownIds));
                setUnknownIds(new Set(pendingResume.unknownIds));
                setIsFlipped(false);
                setPendingResume(null);
              }}
              onRestart={() => resetDeckState(null)}
              onDiscard={() => {
                setPendingResume(null);
                if (authenticatedUserId) {
                  clearLocalCheckpoint(authenticatedUserId, sessionKey);
                }
                void deleteCheckpoint({ sessionKey }).catch(() => {});
              }}
            />
          </div>
        ) : null}

        <div className={styles.workspace}>
          <div className="min-w-0">
        {cards.length === 0 ? (
          <StudyEmptyState
            setId={setId}
            onResetFilters={
              selectedChapter !== "all" || starredOnly || reviewSubsetIds
                ? () => {
                    setSelectedChapter("all");
                    setStarredOnly(false);
                    resetDeckState(null);
                  }
                : undefined
            }
          />
        ) : isCompleted ? (
          <Card className="mx-auto my-6 w-full max-w-xl">
            <CardContent className="space-y-6 py-8 text-center">
              <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-success-subtle text-success-subtle-foreground">
                <CheckCircle2 className="size-7" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h2 className="text-xl font-bold">{t("study.sessionComplete")}</h2>
                <p className="text-sm text-muted-foreground">
                  {lText(
                    locale,
                    `Bạn đã hoàn thành ${cards.length} thẻ trong ${formatDuration(completedDurationSeconds)}.`,
                    `You completed ${cards.length} cards in ${formatDuration(completedDurationSeconds)}.`,
                  )}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 text-left">
                <div className="rounded-xl border border-border bg-background p-4">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-success-subtle-foreground">
                    <CheckCircle2 className="size-4" aria-hidden="true" />
                    {t("study.knowIt")}
                  </div>
                  <p className="mt-1 text-2xl font-bold tabular-nums">
                    {knownIds.size}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-background p-4">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-destructive-subtle-foreground">
                    <XCircle className="size-4" aria-hidden="true" />
                    {t("study.stillLearning")}
                  </div>
                  <p className="mt-1 text-2xl font-bold tabular-nums">
                    {unknownIds.size}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap justify-center gap-2 pt-2">
                {unknownIds.size > 0 ? (
                  <Button onClick={() => resetDeckState(Array.from(unknownIds))}>
                    <RotateCcw className="size-4" aria-hidden="true" />
                    {lText(
                      locale,
                      `Ôn lại ${unknownIds.size} thẻ chưa thuộc`,
                      `Review ${unknownIds.size} unknown cards`,
                    )}
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => resetDeckState(null)}>
                  {t("study.studyAgain")}
                </Button>
                <Button variant="secondary" asChild>
                  <Link href={`/sets/${setId}/learn`}>
                    {lText(locale, "Chuyển sang Chế độ Học", "Switch to Learn Mode")}
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : activeCard ? (
          <div className={styles.session}>
            <div className={styles.folio}>
              <div className={styles.spine}>
                <div className={styles.spineIndex}>
                  <span className={styles.spineLabel}>{lText(locale, "Thẻ ghi nhớ", "Flashcard")}</span>
                  <span className={styles.pageNumber}>
                    {String(safeIndex + 1).padStart(2, "0")}<small> / {cards.length}</small>
                  </span>
                </div>
                <div className={styles.mastery}>
                  <span>{t("study.knowIt")} <strong>{knownIds.size}</strong></span>
                  <span>{t("study.stillLearning")} <strong>{unknownIds.size}</strong></span>
                </div>
              </div>
              <div className={styles.leaf}>
                <div className={styles.toolbar}>
                  <span className={styles.faceHeading}>
                    <span className={styles.faceMark} aria-hidden="true" />
                    {isFlipped !== swapSides ? lText(locale, "Đáp án", "Answer") : lText(locale, "Câu hỏi", "Question")}
                  </span>
                  <div className="flex items-center gap-0.5">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="min-h-11 min-w-11"
                          disabled={!ttsSupported}
                          onClick={() => {
                            if (isSpeaking) {
                              stopSpeech();
                            } else {
                              handleSpeak(isFlipped ? backText : frontText);
                            }
                          }}
                          aria-label={
                            !ttsSupported
                              ? lText(
                                  locale,
                                  "Trình duyệt không hỗ trợ đọc giọng nói",
                                  "Text-to-speech not supported in this browser",
                                )
                              : isSpeaking
                                ? lText(locale, "Dừng đọc", "Stop reading")
                                : lText(locale, "Đọc nội dung thẻ", "Read card aloud")
                          }
                        >
                          {ttsSupported ? (
                            <Volume2
                              className={cn(
                                "size-4",
                                isSpeaking && "text-primary",
                              )}
                              aria-hidden="true"
                            />
                          ) : (
                            <VolumeX className="size-4 text-muted-foreground" aria-hidden="true" />
                          )}
                        </Button>

                        {canEdit ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="min-h-11 min-w-11"
                            onClick={() => {
                              stopSpeech();
                              setEditingQuestionId(activeCard.questionId);
                            }}
                            aria-label={lText(
                              locale,
                              "Chỉnh sửa câu hỏi / đa phương tiện",
                              "Edit card / multimedia",
                            )}
                            title={lText(
                              locale,
                              "Chỉnh sửa câu hỏi",
                              "Edit card",
                            )}
                          >
                            <Pencil className="size-4 text-muted-foreground" aria-hidden="true" />
                          </Button>
                        ) : null}

                        <Button
                          variant="ghost"
                          size="icon"
                          className="min-h-11 min-w-11"
                          onClick={() => void handleStarToggle()}
                          aria-pressed={isStarred}
                          aria-label={
                            isStarred
                              ? t("study.unstarQuestion")
                              : t("study.starQuestion")
                          }
                        >
                          <Star
                            className={cn(
                              "size-4",
                              isStarred
                                ? "fill-primary text-primary"
                                : "text-muted-foreground",
                            )}
                            aria-hidden="true"
                          />
                        </Button>
                      </div>
                    </div>

                    <article
                      data-flashcard
                      data-card-id={activeCard.questionId}
                      data-side={isFlipped ? "back" : "front"}
                      data-direction={cardDirection}
                      aria-live="polite"
                      onPointerDown={(event) => {
                        swiped.current = false;
                        touchStart.current = null;
                        if (!event.isPrimary || event.pointerType !== "touch" || isInteractiveControlTarget(event.target)) return;
                        if (event.target instanceof Element && event.target.closest("audio, video, pre, table, [data-flashcard-media]")) return;
                        touchStart.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
                      }}
                      onPointerCancel={() => { touchStart.current = null; }}
                      onPointerUp={(event) => {
                        const start = touchStart.current;
                        touchStart.current = null;
                        if (!start || start.id !== event.pointerId || window.getSelection()?.toString()) return;
                        const dx = event.clientX - start.x;
                        const dy = event.clientY - start.y;
                        if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
                        swiped.current = true;
                        if (dx < 0 && safeIndex + 1 < cards.length) goToIndex(safeIndex + 1);
                        if (dx > 0 && safeIndex > 0) goToIndex(safeIndex - 1);
                      }}
                      onClick={(event) => {
                        if (swiped.current || isInteractiveControlTarget(event.target) || window.getSelection()?.toString()) return;
                        handleFlipToggle();
                      }}
                      className={styles.turnArea}
                    >
                      <div
                        ref={faceRef}
                        data-flashcard-surface
                        className={cn(styles.flashcard, isFlipped !== swapSides && styles.answer)}
                      >
                        <div key={activeCard.questionId} className={styles.cardContent}>
                          {activeCard.chapter || activeCard.isProjectedFromMc ? (
                            <p className={styles.context}>
                              {[activeCard.chapter, activeCard.isProjectedFromMc && lText(locale, "Từ trắc nghiệm", "From multiple choice")].filter(Boolean).join(" · ")}
                            </p>
                          ) : null}
                          <SafeRichText
                            rich={isFlipped ? backRich : frontRich}
                            fallbackText={(isFlipped ? backText : frontText) || lText(locale, "(Chưa có nội dung)", "(No content)")}
                            className={cn(styles.cardText, (isFlipped ? backText : frontText).length > 72 && styles.longText)}
                          />
                          {(isFlipped ? backGalleryItems : frontGalleryItems).length > 0 || (isFlipped ? backImage : frontImage) ? (
                            <div data-flashcard-media onClick={(e) => e.stopPropagation()} className={styles.cardMedia}>
                              <MediaGallery
                                items={isFlipped ? backGalleryItems : frontGalleryItems}
                                fallbackImageUrl={(isFlipped ? backGalleryItems : frontGalleryItems).length === 0 ? (isFlipped ? backImage : frontImage) : null}
                                fallbackAlt={lText(locale, "Hình ảnh minh họa thẻ", "Flashcard illustration")}
                                variant="compact"
                              />
                            </div>
                          ) : null}
                          {isSafeDisplayImageUrl(isFlipped ? backAudio : frontAudio) ? (
                            <div onClick={(e) => e.stopPropagation()} className="mx-auto w-full max-w-md pt-1">
                              <audio controls preload="metadata" src={(isFlipped ? backAudio : frontAudio) ?? ""} className="w-full" />
                            </div>
                          ) : null}
                          {!isFlipped && showHints && (activeCard.hint || activeCard.hintRich) ? (
                            <div className="text-sm text-muted-foreground">
                              <span className="font-medium">{lText(locale, "Gợi ý", "Hint")}: </span>
                              <SafeRichText rich={activeCard.hintRich} fallbackText={activeCard.hint} inline />
                            </div>
                          ) : null}
                          {isFlipped && (activeCard.explanation || activeCard.explanationRich || explanationGalleryItems.length > 0) ? (
                            <div onClick={(e) => e.stopPropagation()} className={styles.explanation}>
                              <span className="mb-2 block text-xs font-semibold text-foreground">{t("study.explanation")}</span>
                              {activeCard.explanation || activeCard.explanationRich ? (
                                <SafeRichText rich={activeCard.explanationRich} fallbackText={activeCard.explanation} />
                              ) : null}
                              {explanationGalleryItems.length > 0 ? <MediaGallery items={explanationGalleryItems} variant="compact" /> : null}
                            </div>
                          ) : null}
                        </div>
                        <div className={styles.leafFooter}>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="min-h-11 gap-2 text-sm"
                          onClick={(e) => { e.stopPropagation(); handleFlipToggle(); }}
                        >
                          <ArrowLeftRight className="size-3.5" aria-hidden="true" />
                          {isFlipped ? lText(locale, "Lật về mặt trước", "Flip to front") : lText(locale, "Lật thẻ", "Flip card")}
                          {showKeyboardHints ? <kbd className="hidden rounded border border-border px-1.5 py-0.5 font-mono text-[10px] sm:inline">Space</kbd> : null}
                        </Button>
                        <div className={styles.navigation}>
                          <Button type="button" variant="outline" size="icon" className="size-11" disabled={safeIndex === 0}
                            aria-label={t("common.previous")} onClick={(event) => { event.stopPropagation(); goToIndex(safeIndex - 1); }}>
                            <ChevronLeft className="size-4" aria-hidden="true" />
                          </Button>
                          <Button type="button" variant="outline" size="icon" className="size-11"
                            aria-label={t("common.next")} onClick={(event) => { event.stopPropagation(); goToIndex(safeIndex + 1); }}>
                            <ChevronRight className="size-4" aria-hidden="true" />
                          </Button>
                        </div>
                        </div>
                      </div>
                    </article>
              </div>
            </div>

            {/* Rating stays available during flips; outcomes are saved independently of motion. */}
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-medium text-muted-foreground">{lText(locale, "Bạn nhớ thẻ này thế nào?", "How well did you recall it?")}</p>
                {!isFlipped ? <span className="hidden text-xs text-muted-foreground sm:inline">{lText(locale, "Lật thẻ để kiểm tra", "Flip the card to check")}</span> : null}
              </div>
              <div className={styles.ratingRail} role="group" aria-label={lText(locale, "Tự đánh giá thẻ", "Rate your recall")}>
                {(["again", "hard", "good", "easy"] as const).map((rating, index) => (
                  <Button
                    key={rating}
                    type="button"
                    variant="ghost"
                    className={styles.rating}
                    onClick={() => void handleRateCard(rating)}
                  >
                    <span>{rating === "again" ? lText(locale, "Lại", "Again") : rating === "hard" ? lText(locale, "Khó", "Hard") : rating === "good" ? lText(locale, "Tốt", "Good") : lText(locale, "Dễ", "Easy")}</span>
                    {showKeyboardHints ? <kbd className="hidden text-[11px] text-muted-foreground sm:inline">{index + 1}</kbd> : null}
                  </Button>
                ))}
              </div>

              {isFlipped ? (
                <div className="pt-1">
                  <QuestionNotesAndReportBar
                    studySetId={setId}
                    questionId={activeCard.questionId}
                    compact
                    canEdit={canEdit}
                    onEditQuestion={() => {
                      stopSpeech();
                      setEditingQuestionId(activeCard.questionId);
                    }}
                  />
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

          </div>
          <aside className="min-w-0 border-t border-border pt-4">
            <details className={styles.deckOptions}>
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
                <SlidersHorizontal className="size-4 text-muted-foreground" aria-hidden="true" />
                {lText(locale, "Tùy chọn bộ thẻ", "Deck options")}
                <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">{cards.length} {lText(locale, "thẻ", "cards")}</span>
                <ChevronDown className={styles.disclosureChevron} aria-hidden="true" />
              </summary>
            {reviewSubsetIds ? (
              <Badge variant="secondary">{lText(locale, "Đang ôn thẻ chưa thuộc", "Reviewing unknown cards")}</Badge>
            ) : null}
            <div className="grid gap-4 pb-3 sm:grid-cols-2">
              <div className="flex flex-wrap items-center gap-2">
                {bundle.chapters.length > 0 ? (
                  <Select
                    value={selectedChapter}
                    onValueChange={(val) => {
                      setSelectedChapter(val);
                      resetDeckState(null);
                    }}
                  >
                    <SelectTrigger
                      className="min-h-11 w-full"
                      aria-label={lText(locale, "Lọc theo chương", "Filter by chapter")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">
                        {lText(locale, "Tất cả chương", "All chapters")}
                      </SelectItem>
                      {bundle.chapters.map((ch) => (
                        <SelectItem key={ch} value={ch}>
                          {ch}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}

                <div className="flex items-center gap-2 py-1.5">
                  <Switch
                    id="flashcard-starred-only"
                    checked={starredOnly}
                    onCheckedChange={(checked) => {
                      setStarredOnly(checked);
                      setStarredFilterSnapshot(
                        checked ? new Set(bundle.starredIds) : null,
                      );
                      resetDeckState(null);
                    }}
                  />
                  <Label htmlFor="flashcard-starred-only" className="text-xs cursor-pointer">
                    {lText(locale, "Chỉ thẻ gắn sao", "Starred only")} (
                    {bundle.starredIds.size})
                  </Label>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 sm:content-start sm:justify-end">
                <Button
                  variant={isShuffled ? "secondary" : "outline"}
                  size="sm"
                  className="min-h-11"
                  aria-pressed={isShuffled}
                  onClick={() => {
                    setIsShuffled((prev) => !prev);
                    setShuffleSeed((s) => s + 1);
                    setCurrentIndex(0);
                    setIsFlipped(false);
                  }}
                >
                  <Shuffle className="size-3.5" aria-hidden="true" />
                  {lText(locale, "Trộn thẻ", "Shuffle")}
                </Button>

                <Button
                  variant={swapSides ? "secondary" : "outline"}
                  size="sm"
                  className="min-h-11"
                  aria-pressed={swapSides}
                  onClick={() => {
                    stopSpeech();
                    setSwapSides((prev) => !prev);
                    setIsFlipped(false);
                  }}
                >
                  <ArrowLeftRight className="size-3.5" aria-hidden="true" />
                  {lText(locale, "Đảo mặt", "Swap sides")}
                </Button>

                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-11 text-muted-foreground"
                  onClick={() => setResetDialogOpen(true)}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  {lText(locale, "Đặt lại", "Reset")}
                </Button>
              </div>
            </div>
            </details>
          </aside>
        </div>

        <ContextualQuestionEditorModal
          open={Boolean(editingQuestionId) && canEdit}
          onOpenChange={(open) => {
            if (!open) setEditingQuestionId(null);
          }}
          studySetId={setId}
          questionId={editingQuestionId}
          initialQuestion={activeEditingQuestion}
          chapters={bundle.chapters}
          onSaved={(saved) => updateLocalQuestion(saved)}
        />

        <ResetProgressDialog
          open={resetDialogOpen}
          onOpenChange={setResetDialogOpen}
          defaultScope="study_set"
          studySetId={setId}
          studySetTitle={bundle.studySet.title}
          subject={bundle.studySet.subject ?? undefined}
          chapters={bundle.chapters}
          mode="flashcards"
          userId={authenticatedUserId ?? ""}
          onResetComplete={() => {
            void refetch();
            resetDeckState(null);
          }}
        />
      </FocusModeShell>
    </div>
  );
}

export const FlashcardDeck = FlashcardsClient;
