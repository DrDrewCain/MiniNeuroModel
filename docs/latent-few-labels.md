# Latent inputs when labels are few

**Status: plan only, nothing has run.** Everything below is fixed before the first run. Any change made after a run is listed under "Changes after a run", with the reason.

## The question

The machines learn live. An hour gives thousands of seconds to watch, but only about five deliveries per machine. So there are many observations and few answers.

The question: an encoder trained only by watching, with no labels, predicts its own future. Does its latent let a simple head learn more from a few labels, in a city it has never seen, than the raw row does?

## Data

- **Source.** `data/motion-02`, read through the readouts-01 cache. There are no new recordings.
- **Training cities.** The 29 that are not held out: 1,001,506 rows, one every 10 s of a moving machine.
- **New cities.** Boston, Kyiv, Mexico City and Sydney, 30 episodes each. There is one row every 5 s, which gives 64,606 to 88,293 rows per city.
- **One change to the cache.** The 120 held-out episodes are read again to store each row's machine and second, so that moments can be put in the order they happened. Nothing else in the cache changes.

## Encoder, trained without labels

- **Objective.**
  - It is R2's objective without the readout loss.
  - The encoder reads the last `context` frames of the row.
  - The predictor rolls the latent 1, 2, 3, 5 and 8 s ahead, and must match the encoder's own latent of the later frames.
  - SIGReg with weight λ keeps it from collapsing.
  - The predictor gets only the pace known at the moment, never a later pace. Later paces leak; see the top of `collapse-tests.md`.
- **Rows.** The 29 training cities only.
  - Episodes with seed % 7 ≠ 3 are trained on.
  - The held-back episodes, with seed % 7 = 3, are used for stopping and for health.
  - The new cities are never used.
- **Length.**
  - The cap is 4,000 steps, with a batch of 512.
  - The held-back prediction loss is checked every 250 steps, and training stops after 6 checks without improvement.
  - That is about two heavy chunks per setting.
- **Healthy means both of these:**
  - **rank:** the effective rank of the latent, on 20,000 held-back rows, is at least 16;
  - **present:** a ridge probe from the latent reaches at least 0.9 of the R² that the same probe reaches from the raw row.
    - Both probes read the same held-back rows.
    - Both are fitted on 20,000 other training rows.
    - The probe's targets are seven facts 1 s ahead: people near, cars near, the nearest body ahead and to the side, the free cell ahead, whether the crossing is open, and the distance to the crossing.

  These are the collapse tests' measures. Their other three are reported but do not decide anything: spread kept, present above the untrained encoder, and rollout beats copy at 1 s.
- **Settings.** At most eight, one seed each. They are chosen only by rank and present on held-back training episodes, never by the new cities.
  - **The first three:** context 4, width 256, latent 64, with λ = 0.05 (R2's value), 0.2 and 0.5.
  - **The next four** use the λ with the highest present among those three with rank ≥ 16, or the highest present if none reaches 16:
    - latent 128;
    - width 512 with latent 128;
    - context 2;
    - context 1.
  - **The last one** combines the two best changes from that group.
  - **Longer context is not tried.** The cache holds frames −3 to +8, so a context above 4 needs a new cache.
  - **Choice.** The healthy setting with the highest present wins. Within 0.01 of present, the one with fewer weights wins.
- **Seeds.** The chosen setting is trained again with seeds 2 and 3.
  - The judged run uses seed 1, the screening seed, named now.
  - Seeds 2 and 3 are reported beside it, and any of them that is not healthy is reported.
- **Controls at the chosen size,** with rank and present reported for both:
  - the untrained encoder with the same seed;
  - a PCA of the raw row to the latent's width, fitted on the training cities without labels.
- **If no setting is healthy,** that is the finding. No head is fitted, and we look at why.

## What one forward costs in a worker

The encoder reads 96 values per frame. The weights include biases.

| Setting | Weights | Multiply-adds per forward | Bytes at 8 bits |
|---|---|---|---|
| context 4, width 256, latent 64 | 180,800 | 180,224 | about 181 KB |
| context 4, width 256, latent 128 | 197,248 | 196,608 | about 197 KB |
| context 4, width 512, latent 128 | 525,440 | 524,288 | about 525 KB |
| context 2, width 256, latent 64 | 131,648 | 131,072 | about 132 KB |
| context 1, width 256, latent 64 | 107,072 | 106,496 | about 107 KB |

- **Load in use.** Four machines once a second come to at most about 2.1 million multiply-adds a second.
- **Measured time.** The time per forward will be measured in Node on the trained weights.
- **Float or 8 bits.** The judged latents come from float weights. For the same encoder with its weights rounded to 8 bits per output row, rank and present are reported.

## The head, the same for every input

- **Fit.** Ridge, closed form, one fit per target, with an unpenalised intercept.
- **Input scaling.** It comes from the training cities, without labels. For a latent, it comes from the training cities' latents.
- **Target scaling.** It comes from the few labels.
- **Penalty.** One per target, chosen from the few labels alone.
  - The grid is ten values from 10⁻³ to 10⁶, the same for every input.
  - **Folds:** one machine is left out at a time when at least two machines have labels. Otherwise the labels are split into four blocks in time order.
  - Folds are never drawn at random, because neighbouring moments are 5 s apart and nearly the same.
  - If any input picks an end of the grid in more than 5% of its fits at some label count, the grid is widened by two decades at that end for every input, before anything is judged.
- **A binary target with no positive among the labels** is predicted as 0 for every input.

| Input | Width | Role |
|---|---|---|
| Raw row | 392: four frames of 96, plus the 8 pace columns | the opponent |
| Latent | 64 or 128: the encoder's output now, no rollouts | judged |
| Raw and latent | 456 or 520 | judged |
| Untrained encoder | the latent's width | reported against raw |
| Raw and untrained encoder | 456 or 520 | reported against raw |
| PCA of the raw row | the latent's width | reported against raw |
| MiniMac-13 hidden state | MiniMac's width | reported against raw, on its own subsample (see below) |

## Labels as they would come in live

- **The stream.** A city's moments in the order they happen.
  - Episodes run in seed order.
  - Inside an episode, the four machines' moments are interleaved by second.
  - A moment is a cache row: every 5th second of a moving machine.
- **Starts.** There are 20 starts per city, s = 1 to 20.
  - The stream begins at the first moment of episode s.
  - The first N moments get their labels, for N = 20, 50, 100, 300, 1,000 and 10,000.
- **How long that is.** With four machines moving, 20 labels are about the first half minute of an episode, and 300 are about six minutes. 10,000 labels take 3.4 to 4.7 episodes.
- **Evaluation rows.** Episodes 26 to 30 of the same city, the same rows for every start and every input: 11,503 to 14,638 rows per city.
  - No stream reaches episode 26. The fewest rows from any start to the end of episode 25 are 12,042, in Mexico City.
- **Delay.** A label is known 5 s after its moment (8 s for the longest readout). That delay is ignored here, because evaluation is on later episodes.

## What is judged

- **Measures.** The readouts' six: blocked (stop Brier), progress (MAE) and close (Brier), each at 3 s and at 5 s.
- **Scores.** Each score is per city, start, N and input, on the evaluation rows. Each input is compared with raw on the same rows.
- **Interval.**
  - The unit is the start.
  - It uses 10,000 bootstrap draws, resampling the 20 starts within each city.
  - The pooled value is the mean of the four city means, and the interval is the 95% percentile interval.
  - Per-city means are reported, with how many of the four cities favour each side.
- **What the interval covers.** Label streams in four cities, on fixed evaluation episodes. It does not stand for a fifth city.
- **Overlap at large N.** At 1,000 and 10,000 labels, the streams of different starts overlap, so those intervals are too narrow. They are reported, not judged. At 300 labels or fewer, a stream stays inside its first episode, since the shortest first episode has 764 rows, so different starts share no labelled moment.
- **The rule, as the coordinator gave it.** The latent earns its place if, at 300 labels or fewer, latent alone or together with raw beats raw on at least one judged measure, with a paired 95% interval that excludes zero, and is worse on none.
  - **Read this way:** the win and "worse on none" are judged within the same input and the same N.
  - **Worse** means an interval that excludes zero against the latent.
  - That makes eight cells (two inputs and four label counts) of six measures each: 48 intervals.
- **Chance of a false pass: needs a decision before the run.** With no real effect, a cell has up to six chances for an interval to exclude zero in the latent's favour. That is up to about 15% per cell, less because the measures move together. The eight cells are not independent either, since the streams are nested in N. The chance of a pass with no effect could be a fifth or more.
  - Proposed: the winning interval is widened to 99.4% (0.05 split over the eight cells), and "worse" stays at 95%.
  - The coordinator decides before the run; until then, the rule stands as given.
- **Every other input** is reported against raw in the same way, MiniMac-13 included.

## Reference lines, with no new labels and not judged

On the same evaluation rows, with no labels from the new city:
- constant velocity;
- R0, the ridge on the 1,001,506 training rows;
- R1, seeds 1 to 3, from readouts-01-long.

They show what a head from 20 labels is up against.

## The MiniMac-13 input

- **Text.** A short text of the facts in the row:
  - every field of the moment's frame that the raw row holds, in the recording's order;
  - for the nearest bodies, only those present;
  - speed and pace for the three earlier seconds.

  Distances and speeds are rounded to 0.1, and charge to a whole percent. The template and one worked example go into the code and its test before any MiniMac run.
- **State.** The mean of the last hidden layer over the text's tokens, chosen now. The checkpoint is `checkpoints/minimac-13`: 1.0 billion weights, 190 million active per token, 4 GB, read only.
- **Rows.**
  - The labels at N ≤ 300 for the 20 starts: at most 6,000 per city.
  - Every k-th evaluation row in stream order, about 2,000 per city.
  - Raw, and every other input, is scored on this same subsample for the comparison with MiniMac.
  - 1,000 and 10,000 labels are left out for this input.
- **Timing first.** One shard of 256 texts is timed first. If the rest would take more than eight chunks, the evaluation rows are cut to 1,000 per city, and the doc says so.
- **What it is.** A reference only: it cannot run in a worker, and it needs about 4 GB while loading.

## What this test cannot show

- **The judged labels are sensed futures.** In live learning they arrive 5 s after every second watched, so a machine has thousands after an hour. The answers that come once per delivery are arrival time, energy and misses.
  - Arrival time is reported for every input, with labels counted in moments.
  - Counting labels in deliveries would need another stream. That is a question for the coordinator, not part of this plan.
- **The encoder is frozen** after the 29 cities. Going on learning from the new city's unlabelled seconds is not tested here.

## Cost in the heavy lane

Others go first, and each chunk is under four minutes.

| Step | Chunks |
|---|---|
| Add each held-out row's machine and second to the cache | 1 to 2 |
| Encoder settings, at most eight | up to 16 |
| Seeds 2 and 3, and the untrained and PCA controls | 4 to 5 |
| Latents, PCA, ridge fits and intervals for every input except MiniMac | about 4 |
| MiniMac-13: one timing shard, then the texts | 1, then up to 8 |

- **Total.** At most about 35 chunks, a little over two hours of the heavy lane.
- **Memory.** Encoder training holds the training frames in memory, about 2.3 GB, as the readout runs did.
- **Disk.** Under 100 MB of new files.

## Afterwards

A second page, after the result and not a run: what a latent could do that no direct head can. It covers:
- imagining the same moment under another action (start, wait, or another street), checked against our paired replays;
- the drones' camera, where no hand-made row exists.

## Changes after a run

None yet.
