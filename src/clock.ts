// The time the seminar lifecycle sweep checks against. Tests move it forward instead of waiting out
// a real seminar.
export const clock = {
  now: (): number => Date.now(),
};
