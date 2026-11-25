// The draft's timing and size (D-42), bundled with the code and never Remote Config parameters
// (D-09). Research A1 set them from the smoke records: warm Nano drafts in about 10 to 17 s and cold
// in about 23 to 30 s, and the cloud's first text arrives in 1.5 to 3.9 s. They live in this one
// module so plan 03-14's live check can tune them if the fallbacks fire early.

// A device draft that hasn't settled this long after it got the device lane is abandoned, and the
// lane is held as a zombie until the call settles, with triage's semantics (D-41).
export const DRAFT_WATCHDOG_MS = 45_000;
// A cloud draft with no text this long after it was sent, or not done this long after, has timed
// out. The first of these is a stall, and a stall is sent once more before the draft is called
// unavailable (a call that stalls answers in about 2.5 s when sent again); a draft that had begun to
// stream is never sent again. The values stay: the first text arrives in 1.5 to 3.9 s.
export const DRAFT_CLOUD_FIRST_TEXT_MS = 10_000;
export const DRAFT_CLOUD_DEADLINE_MS = 30_000;
// The tokens a device draft keeps free for its answer: a draft prompt fits the device only when its
// estimate stays within the device cap less this (D-10).
export const DRAFT_OUTPUT_RESERVE = 1024;
