# What the live latent line learned (2026-12-17, corrected after the independent recount)

**The question.** A machine watches its own stream, one row of 96 numbers a second. Can it learn, by watching, a memory of the past that predicts whether the crossing ahead opens within 5 s? And can that memory match a plain learner that is simply given the last 32 seconds?

**The answer, on 19 cities with one stream each (episode 3, the streams with at least 10 waits): no.**
- No learned memory or encoder matches the learner given 32 s directly.
- The encoder trained by the labels gets 75% of that learner's gain over the plain rate. The rest stay near the plain rate.
- A hand-made live table beats every network learner by far.
- Among learners without a hand-made key, 32 s given directly is this study's working answer. It is not on the page: the page has no crossing learner, and what runs there is a regression on the trip's plain facts and on MiniMac's hidden state for delivery time and energy.

The recount, by an independent AI agent with no part in the runs and before the gate and the ridge below, reproduced every label (0 of 16,066 asked moments differ), score and interval, and found no leak.

| Learner (each at its best rate) | Brier, minutes 30 to 60 | Against 32 s given [95% interval] |
|---|---|---|
| Live table of the share opened, by signal and seconds closed (hand-made; key chosen knowing the answer) | **0.044** | +0.084 [+0.065, +0.104], 19 of 19 |
| Raw learning, 32 s given directly | 0.127 | |
| Raw learning, now plus the seconds-closed count (oracle) | 0.126 | +0.001 [−0.018, +0.021] |
| Encoder of 32 s trained by the labels (beside only) | 0.149 | −0.021 [−0.029, −0.013] |
| Encoder of 32 s, untrained and frozen | 0.187 | |
| Memory trained by the labels, own rate, rebuilt replay | 0.197 | −0.070 [−0.092, −0.047] |
| JEPA encoder of 32 s, width 256 (try 2) | 0.201 | −0.073 [−0.096, −0.049] |
| The same memory, started to remember 2 to 32 s (try 1) | 0.209 | −0.081 [−0.101, −0.059] |
| Watching memory, one shared rate | 0.216 | −0.089 |
| The numbers alone (1 s) | 0.216 | |
| The plain rate | 0.214 | |

**What was learned.**
- **The past matters through how long the crossing has been closed.**
  - The share that opened is a step. It is 0.02 to 0.08 up to 17 s closed at a signal, and 1.00 from 18 s.
  - Here 32 s beats 1 s by +0.089 [+0.061, +0.114] (0.127 against 0.216), on 16 of 19 streams. The +0.10 on 18 of 19 belongs to step 1's rates (0.134 against 0.239).
  - The label comes from the simulator's ground truth and agrees with the hidden timer on all moments checked.
  - For "blocked within 8 s" the past did not help, so that event was dropped.
- **The readout used here captures only about half of what the count is worth.**
  - Given the exact count, it gains 0.088 over the plain rate. The live table gains 0.170.
  - The readout learns a smooth ramp in the count, 0.52 at 17 s and 0.61 at 18 s, where the truth jumps from 0.08 to 1.00. So "the readout is fine" was wrong.
  - Every learner here was judged through that readout.
- **The recurrent memories gained over their untrained start only where waits were many.** This was found after looking at the data.
  - Started to remember on scales of 2 to 32 s, the cell keeps 0.8 to 0.9 per second.
  - Overall it is only level with its own untrained start: +0.002 [−0.026, +0.029].
  - On the 10 streams with 60 waits or more, it gains +0.043 [+0.020, +0.066]. On the other 9 it loses −0.043 [−0.075, −0.013].
- **Watching left the encoder level with its untrained twin or behind it, depending on the rate.**
  - With rates picked on minutes 1 to 30, the difference is −0.002 [−0.017, +0.013].
  - At each learner's best rate on minutes 30 to 60, it is −0.014 [−0.025, −0.000]. Dropping any one of 12 streams makes that interval touch zero.
- **What the runs do not separate.**
  - One rate drove both the encoder and its readout. So "learned the wrong thing" is not separated from "a readout chasing a moving encoder".
  - The watched latents are about 15 times larger than the untrained ones (measured on two streams), and nothing rescales them for the readout. So the test may have handicapped the candidate.
- **Even trained straight on the labels, the encoder ends 0.021 behind a readout of the same 32 s window.** Why was not measured.
- **Several best rates sit at 1e-4,** the lowest rate run.

**What stays.** The four final cities (Mumbai, Paris, São Paulo and Tokyo) are unspent. Details are in `docs/live-latent.md`; the numbers are in `data/live-02/` (`step-one.json`, `step-two.json`, `checks.json`, `tries.json`, `readback.json`, `latent-readback.json`, `table.json`). The plan for one next version is in `docs/live-next-plan.md`.

**After the plan (2026-12-17).** The next version stopped at its gate. With the planned readout, and then with each of three readouts chosen on `data/live-02` (thermometer, range tents, Fourier), the oracle given the closed count stays 0.050 to 0.072 behind the hand-made table (0.072 with the planned readout on the fresh streams). The largest part of the gap is at counts where the truth is flat, not at the step. Details are in `docs/live-latent.md`.

**Reopened on 2026-12-17.** The gate of the next version tested the readout's optimiser, and it could stop the candidate, so the encoder was never measured in that version. Such a gate stays as a reported check, but it no longer keeps the candidate and its twin from running. The results and stop notes here stay as they were, as history; nothing old is scored again into a pass.

**The page's running ridge as readout (2026-12-17).** On the same 19 streams, the page's own ridge learner given the count by signal scores 0.055, 0.011 behind the table, and given 32 s directly it scores 0.237, worse than the plain rate (0.214).
