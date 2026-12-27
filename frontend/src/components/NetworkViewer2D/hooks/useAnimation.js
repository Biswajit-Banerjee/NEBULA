import { useState, useEffect, useRef } from 'react';

// Helper: find next populated gen after `cur` in sorted array
const nextPopulated = (gens, cur) => {
  for (let i = 0; i < gens.length; i++) {
    if (gens[i] > cur) return gens[i];
  }
  return null; // already at or past last
};

// Helper: find previous populated gen before `cur` in sorted array
const prevPopulated = (gens, cur) => {
  for (let i = gens.length - 1; i >= 0; i--) {
    if (gens[i] < cur) return gens[i];
  }
  return null; // already at or before first
};

// Helper: find first populated gen >= floor in sorted array
const firstPopulatedAtOrAfter = (gens, floor) => {
  for (let i = 0; i < gens.length; i++) {
    if (gens[i] >= floor) return gens[i];
  }
  return gens.length > 0 ? gens[gens.length - 1] : floor;
};

function useAnimation(
  currentGeneration,
  setCurrentGeneration,
  maxGeneration,
  minGeneration = 0,
  populatedGens = [],
  minVisibleGeneration = minGeneration,
  setMinVisibleGeneration = null
) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [transitionSpeed, setTransitionSpeed] = useState(2); // Default 2 seconds
  const playIntervalRef = useRef(null);
  const transitionInProgressRef = useRef(false);
  const transitionTimerRef = useRef(null); // track setTimeout for cleanup
  // Keep refs so the interval closure sees the latest values
  const populatedGensRef = useRef(populatedGens);
  populatedGensRef.current = populatedGens;
  const minVisibleRef = useRef(minVisibleGeneration);
  minVisibleRef.current = minVisibleGeneration;

  // Handle animation playback
  useEffect(() => {
    if (isPlaying) {
      // Clear any existing interval
      if (playIntervalRef.current) {
        clearInterval(playIntervalRef.current);
      }
      
      // Set new interval based on transition speed
      playIntervalRef.current = setInterval(() => {
        setCurrentGeneration((prev) => {
          const floor = Math.max(prev, minVisibleRef.current ?? minGeneration);
          const next = nextPopulated(populatedGensRef.current, floor);
          // If no next populated gen, stop playing
          if (next === null) {
            setIsPlaying(false);
            return prev;
          }
          
          // Only advance if we're not already in transition
          if (!transitionInProgressRef.current) {
            transitionInProgressRef.current = true;
            
            // Set a timeout to mark the transition as complete
            clearTimeout(transitionTimerRef.current);
            transitionTimerRef.current = setTimeout(() => {
              transitionInProgressRef.current = false;
            }, Math.min(1000, transitionSpeed * 500));
            
            return next;
          }
          return prev;
        });
      }, transitionSpeed * 1000);
    } else if (playIntervalRef.current) {
      clearInterval(playIntervalRef.current);
    }

    return () => {
      if (playIntervalRef.current) {
        clearInterval(playIntervalRef.current);
      }
      clearTimeout(transitionTimerRef.current);
    };
  }, [isPlaying, maxGeneration, minGeneration, setCurrentGeneration, transitionSpeed]);

  const togglePlay = () => {
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }

    const firstGen = populatedGens.length > 0 ? populatedGens[0] : minGeneration;
    const activeMin = minVisibleGeneration !== undefined ? minVisibleGeneration : minGeneration;

    // About to start playing
    if (currentGeneration >= maxGeneration) {
      if (activeMin < maxGeneration) {
        // Replay within the user's selected [minVisibleGeneration, maxGeneration] window
        setCurrentGeneration(firstPopulatedAtOrAfter(populatedGens, activeMin));
      } else {
        // Both handles are stacked at maxGeneration — restart cleanly from the beginning
        if (setMinVisibleGeneration) setMinVisibleGeneration(firstGen);
        setCurrentGeneration(firstGen);
      }
    } else {
      // Immediate advance to next populated gen (never below activeMin)
      const floor = Math.max(currentGeneration, activeMin);
      const next = nextPopulated(populatedGens, floor);
      if (next !== null) setCurrentGeneration(next);
    }

    transitionInProgressRef.current = false;
    setIsPlaying(true);
  };

  const stepForward = () => {
    const next = nextPopulated(populatedGens, currentGeneration);
    if (next !== null) {
      transitionInProgressRef.current = true;
      setCurrentGeneration(next);
      clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = setTimeout(() => { transitionInProgressRef.current = false; }, 500);
    }
  };

  const stepBackward = () => {
    const prev = prevPopulated(populatedGens, currentGeneration);
    if (prev !== null) {
      transitionInProgressRef.current = true;
      setCurrentGeneration(prev);
      clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = setTimeout(() => { transitionInProgressRef.current = false; }, 500);
    }
  };

  return {
    isPlaying,
    togglePlay,
    stepForward,
    stepBackward,
    transitionSpeed,
    setTransitionSpeed
  };
}

export default useAnimation;