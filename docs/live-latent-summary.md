# What the live latent line learned (2026-12-17)

**The question.** A machine watches its own stream, one row of 96 numbers a second. Can it learn, by watching, a memory of the past that predicts whether the crossing ahead opens within 5 s? And can that memory match a plain learner that is simply given the last 32 seconds?

**The answer, on the 12 tuning cities (19 streams with at least 10 waits): no.** None of the learned memories or encoders comes close to the learner given 32 s directly. That learner stays the working answer.

| Learner (each at its best rate) | Brier, minutes 30 to 60 | Against 32 s given [95% interval] |
|---|---|---|
| Raw learning, 32 s given directly | **0.127** | |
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
- **The past matters through one number: how long the crossing has been closed.**
  - Given that count beside the present numbers, a learner is level with one given all 32 s. The opening falls in a 15 to 22 s phase of the cycle.
  - The label comes from the simulator's ground truth and agrees with the hidden timer on all 14,728 moments checked.
  - Here 32 s beats 1 s by +0.10 [+0.08, +0.13], on 18 of 19 streams.
  - For "blocked within 8 s" the past did not help, so that event was dropped.
- **Recurrent memories did not learn the count.**
  - The first cell kept only half of itself per second, so it forgot within seconds. The same cell left untrained was therefore no real opponent.
  - Started to remember on scales of 2 to 32 s, the cell keeps 0.8 to 0.9 per second. Even so, trained by the labels, it is only level with its own untrained start: +0.002 [−0.026, +0.029].
  - Over one hour of a stream (a few hundred waits), the labels did not teach either memory what 32 s given directly provides.
- **Watching did not help the encoder.**
  - With future latents and SIGReg, the trained encoder ends behind the same encoder untrained: −0.014 [−0.025, −0.000].
  - At matched rates the two are level only at the lowest rate, 1e-4.
  - One rate drove both the encoder and its readout. So this does not separate "learned the wrong thing" from "a readout chasing a moving encoder".
- **Even trained straight on the labels, the encoder ends 0.021 behind a readout of the same 32 s window.** Why was not measured.
- **Several best rates sit at the edge of the grid:** 1e-4, the lowest rate run.
- **For the next attempt.**
  - On this machine each watched second costs mostly fixed overhead: at full width, 54 to 70 ms for the JEPA learner, whether it ran 6 or 9 starts.
  - Disk goes on saved optimiser state, not on results. A full-width learner keeps only forecasts, seeds, rates, the code hash and two streams' final weights, about 25 MB.

**What stays.** Raw learning with 32 s given directly is this study's working answer. It is not on the page: the page has no crossing learner, and what runs there is a regression on MiniMac's hidden state for delivery time and energy. The four final cities (Mumbai, Paris, São Paulo and Tokyo) are unspent. Details are in `docs/live-latent.md`; the numbers are in `data/live-02/` (`step-one.json`, `step-two.json`, `checks.json`, `tries.json`, `readback.json`, `latent-readback.json`).
