# One next version: the JEPA encoder, made fair (plan fixed 2026-12-17, before any run)

**Kept from the last version.**
- It starts from zero.
- **Same question:** the crossing opens within 5 s. **Same labels.**
- **Same pool rule:** a moment enters at t + 8.
- **Same form:** an encoder of 32 s (width 256, latent 128), future latents, SIGReg, decoding the present, the pace as the action, and the readout's gradient stopped.

**What changes, the same for every learner.**
1. **Rates.**
   - The encoder and the readout get their own rates: encoder 3e-5, 1e-4 or 3e-4; readout 1e-4, 3e-4, 1e-3 or 3e-3.
   - Each learner's rate or pair is picked on its mean Brier in minutes 1 to 30, then scored on minutes 30 to 60.
   - That covers the candidate, its untrained twin, 32 s given directly, the numbers alone and the oracle.
2. **The latent is scaled** by its own running mean and spread, per number, before the readout. The same goes for the twin. The watched latents were about 15 times larger than the untrained ones.
3. **A readout that can use a count.**
   - **Why the present one wins only half.** Given the exact count, it learns a ramp (0.34 at 15 s, 0.52 at 17 s, 0.61 at 18 s), where the share opened steps from 0.08 to 1.00 between 17 and 18 s.
   - One scaled number among 97 needs large weights to make that step, and small live steps reach them slowly.
   - **The new readout** keeps the present small network and adds an additive part beside it. Every scaled input passes through 12 fixed tent functions on −3 to +3, with learned weights. That lets any one input make a step.
   - It is generic, not a crossing rule, and every learner gets it. It still favours a learner whose count sits in one number, as in the oracle.
   - **The gate:** before any encoder runs, the oracle with this readout must come within 0.01 of the table. If it cannot, this version stops there, and that is reported.

**Opponents.**
- 32 s given directly.
- The same encoder, untrained.
- The live table of the share opened by signal and seconds closed. It is hand-made, its key was chosen knowing the answer, and its weight is fixed at 1.
- The plain rate.
- The numbers alone, which the marks need.
- One more seed per learner, if time allows.

**Marks, unchanged.**
- **"It learned by watching":** better than its untrained twin, the numbers alone and the plain rate, each with an interval above zero.
- **"Worth using":** also not worse than the best simple learner by more than 0.01. Today the best simple learner is the table, at 0.044.

**Fresh tuning streams.** 22 cities, one stream each, as now:
- episode 31 of the 19 kept cities (never recorded);
- episode 1 of Dubai, Istanbul and London (never recorded; the simulator knows them).

They are recorded with the collection's settings: simulator 335eea91, rover, 3,600 s, 4 machines, explore 0.3, drain 1,800, moves 0.3. Streams are kept by the existing rule, at least 10 waits in minutes 30 to 60, read from the labels before any learner runs. Mumbai, Paris, São Paulo and Tokyo stay for the end.

**Cost.**
- **Starts:** 264 for the candidate (22 streams by 12 pairs) and 88 for each other learner.
- **Lane jobs, one seed, about 28:**
  - the candidate in 11 groups of 24 starts, each about 70 ms a second, so two pieces each;
  - the twin, 32 s, the numbers alone and the oracle in one or two jobs each;
  - the table in seconds;
  - recording the 22 streams, to be timed on the first.
- **Time:** about 2 hours of lane time. At this morning's sharing, about 3.5 hours by the clock. A second seed doubles it.
- **If time is short,** the encoder grid drops to 1e-4 and 3e-4, written down before the run.
- **Disk.** Everything goes to a new `data/live-03`, kept under 1 GB:

  | What | Size |
  |---|---|
  | Streams | 150 MB |
  | Recordings, in `data/motion-02` | 15 MB |
  | Forecasts | about 40 MB |
  | Two streams' final weights per learner | about 150 MB |
  | Temporary state, one group at a time | at most 340 MB |
  | At the end | about 0.35 GB a seed |

  `data/live-02` stays at 2.85 GB, unchanged. 15 GB are free.
- **What could be dropped, if you decide; nothing is deleted.** The training states of runs already scored in `data/live-02`, about 2.3 GB, would go; their forecasts and setups stay, but the memory read-backs could no longer be re-run:
  - the step 2 memories (1.2 GB);
  - repair (a) (0.6 GB);
  - try 1 (0.3 GB);
  - the width-32 JEPA (0.1 GB);
  - the dropped stop_8 runs (0.2 GB).
