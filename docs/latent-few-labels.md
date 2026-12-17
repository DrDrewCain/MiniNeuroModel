# Latent inputs when labels are few

**Status: done. The encoder settings ran, and none is healthy. Track A ran: MiniMac-13's hidden state loses to the raw facts and to a random map of them. Track B's ceilings ran. The second round for a frozen encoder is dropped, because the encoder now learns live, planned in `live-latent.md`.** Results are in the last two sections. Everything above "Result of the encoder settings" was fixed before the first run. Any change made after a run is listed under "Changes after a run", with the reason.

**Words used here.** The work was done by AI agents taking turns on one shared machine. The *coordinator* is the agent that directed the work, set the marks and ruled on changes. The *browser engineer* is the agent that built the web page. The *heavy lane* is the single queue on that machine for jobs that use Python, the GPU or model weights; its jobs ran one at a time, in pieces of at most four minutes.

## The question

The machines learn live. An hour gives thousands of seconds to watch, but only about five deliveries per machine. So there are many observations and few answers.

The question: an encoder trained only by watching, with no labels, predicts its own future. Does its latent let a simple head learn more from a few labels, in a city it has never seen, than the raw row does?

## Data

- **Source.** `data/motion-02`, read through the readouts-01 cache. There are no new recordings.
- **Training cities.** The 29 that are not held out: 1,001,506 rows, one every 10 s of a moving machine.
- **New cities.** Boston, Kyiv, Mexico City and Sydney, 30 episodes each. There is one row every 5 s, which gives 64,606 to 88,293 rows per city.
- **One addition to the cache.** The 120 held-out episodes are read again, and a file beside the cache stores four things for each row:
  - its machine and second, so that moments can be put in the order they happened;
  - the delivered trip it belongs to, if any;
  - the second that trip was delivered.

  Nothing already in the cache changes.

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
  - The held-back loss is checked every 250 steps, and training stops after 6 checks without improvement. As built, the check used the whole loss: prediction plus λ times SIGReg, not prediction alone (see the result).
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
  - **The last one** joins the better of the two size changes with the better of the two context changes, each judged by present.
  - **Longer context is not tried.** The cache holds frames −3 to +8, so a context above 4 needs a new cache.
  - **Choice.** The healthy setting with the highest present wins. Within 0.01 of present, the one with fewer weights wins.
- **Seeds.** The chosen setting is trained again with seeds 2 and 3.
  - The judged run uses seed 1, the screening seed, named now.
  - Seeds 2 and 3 are reported beside it, and any of them that is not healthy is reported.
- **Controls at the chosen size,** with rank and present reported for both:
  - the untrained encoder with the same seed;
  - a PCA of the raw row to the latent's width, fitted on the training cities without labels.
- **If no setting is healthy,** that is the finding. The test stops there and is reported. No head is fitted, and we look at why.
- **Report point.** After the encoder settings, the result goes to the coordinator before any head is fitted.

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
| Latent | 64 or 128: the encoder's output now, no rollouts | the main question |
| Raw and latent | 456 or 520 | secondary |
| Untrained encoder | the latent's width | the latent must beat it in the main cell; secondary against raw |
| Raw and untrained encoder | 456 or 520 | secondary |
| PCA of the raw row | the latent's width | the latent must beat it in the main cell; secondary against raw |
| MiniMac-13 on the long text | MiniMac's width | secondary, on its own subsample (see below) |
| MiniMac-13 on the short text | MiniMac's width | secondary, on the same subsample |
| Raw, the long text's facts | the anchor frame and the earlier speeds and paces | the long text's opponent |
| Raw, the short text's facts | eleven facts | the short text's opponent |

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
- **The main question, named before any run.** Latent alone against raw, on blocked at 3 s (stop Brier), at 300 labels, with a 95% interval pooled as above.
  - **The latent earns its place** if that interval excludes zero in its favour, and if at 300 labels it is worse on none of the six measures. Worse means a 95% interval that excludes zero against it.
  - **Why one question.** This replaces the rule first given, which allowed a win in any of eight cells: two inputs, four label counts and six measures each, 48 intervals in all. With no real effect, a cell has up to six chances of an interval that excludes zero in the latent's favour, up to about 15%. The cells are not independent, because the streams are nested in N. So the chance of passing with no effect could be a fifth or more.
- **"What it learned by watching helps."** A win over raw alone can mean only that 64 numbers are easier to fit from few labels than 392. For this sentence, the latent must also beat both PCA and the untrained encoder of the same width on the same cell, each with a 95% interval that excludes zero.
  - If it beats raw but not PCA, the finding is "fewer numbers help", and we say that.
  - If it beats raw and PCA but not the untrained encoder, the finding is that a random nonlinear map of the row helps, not watching.
- **Secondary results.** Everything else is reported as secondary: every other input, label count and measure, and MiniMac-13. A secondary win needs a 99.4% interval that excludes zero; a secondary "worse" uses 95%.

## Reference lines, with no new labels and not judged

On the same evaluation rows, with no labels from the new city:
- constant velocity;
- R0, the ridge on the 1,001,506 training rows;
- R1, seeds 1 to 3, from readouts-01-long.

They show what a head from 20 labels is up against.

## The MiniMac-13 input

- **Two texts.** MiniMac reads each moment twice, as two separate inputs.
  - **The long text holds the whole frame:**
    - every field of the moment's frame that the raw row holds;
    - the nearest bodies, only those present, nearest first;
    - speed and pace for the three earlier seconds.

    Speeds and the bodies' distances and speeds are rounded to 0.1. The route, goal, crossing and free distances, and charge, are rounded to whole numbers. It is at most 256 tokens.
  - **The short text** holds eleven facts. It is what a page could afford at 16.5 ms per token.
  - **Each text has its own opponent,** "raw, exactly the same facts", as numbers. The full raw row stays beside both.
  - Comparing the two texts shows whether the rest of the frame helps.
- **Correction (2026-12-16).** An earlier version of this plan cut the text to 64 tokens, because MiniMac-13 was said to be trained on at most 64. That figure came from the coordinator and was wrong.
  - MiniMac-13 was trained on rows of 256 tokens: `data/stream-07/batches.pt` has the shape (3072, 8, 257), and the 24 steps after growth were 2 rows of 256 each.
  - 64 was only the limit per call in the browser code, now 128.
- **Long text, counted on 1,000 training rows.**
  - Median 170 tokens, 99th percentile 312, at most 338.
  - 50 of the 1,000 rows (5%) go over 256, all of them crowded moments with many bodies. Bodies come last, nearest first.
  - **Proposed rule, for the coordinator to accept or replace:** while a text is over 256 tokens, its farthest body is dropped whole, then the next farthest, and so on.
    - In those rows, "raw, exactly the same facts" marks the same bodies as absent, so the facts stay identical.
    - This drops facts in about 5% of rows, against the instruction to cut rows before facts.
    - The number of rows and bodies dropped is reported.
  - A more compact wording still had 3% over 256, so wording alone does not solve it.
  - **Example:** "Rover to pickup. Speed 1.8, accel 0, turn 0, pace 1. Before: 1.8 at 1, 1.8 at 1, 1.8 at 1. Charge 82, load 0. Goal 20 ahead, 32 side, 86 left. Path 2 0, 5 0, 10 0, 20 1. No crossing. Free 10 10 10 10 10 10 10 10. People 1, cars 0, machines 3. Machine -12.1 ahead, side -0.9, moving 0 0. Machine -13.9 ahead, side -0.9, moving 0 0. Machine -15.7 ahead, side -0.9, moving 0 0. Person 19.7 ahead, side 1, moving 0 0."
- **Short text, counted on the same rows.**
  - **The facts,** chosen by what they are, before any result: the stage, speed, pace, the distance to the next crossing and whether it is open, the free distance straight ahead, people near, cars near, and the nearest body's kind with its distance ahead and to the side.
  - **Rounding:** speeds and the nearest body's distances to 0.1; the crossing and the free distance to whole metres. The earlier seconds are left out.
  - **Example:** "Rover to pickup. Speed 1.8, pace 1. No crossing. Free 10 m ahead. People 1, cars 0. Nearest machine -12.1 ahead, side -0.9." That is 54 tokens.
  - **Length:** median 52 tokens, at most 62.
  - **Its opponent** is these eleven facts as numbers, with the stage and the body's kind as one-hot columns.
- **State.** The mean of the last hidden layer over the text's tokens, chosen now. The checkpoint is `checkpoints/minimac-13`: 1.0 billion weights, 190 million active per token, 4 GB, read only.
- **Rows.**
  - The labels at N ≤ 300 for the 20 starts: at most 6,000 per city.
  - Every k-th evaluation row in stream order, about 2,000 per city.
  - Raw, and every other input, is scored on this same subsample for the comparison with MiniMac.
  - 1,000 and 10,000 labels are left out for this input.
- **Timing first, at the end of the queue.** One shard of 256 texts is timed after everything else in this test.
  - First, memory pressure and swap are checked. If free memory is under 30%, the shard waits.
  - If the rest would take more than eight chunks, evaluation rows are cut before any fact is: first to 1,000 per city, then fewer, and the doc says so.
- **What it is.** A reference only: it cannot run in a worker, and it needs about 4 GB while loading.

## Labels counted in deliveries (secondary)

- **Why.** The six judged labels are sensed futures. In live learning they arrive 5 s after every second watched, so after an hour a machine has thousands of them. The answers the live learner really lacks come once per delivery.
- **Count first.** Deliveries are counted per new city in episodes 1 to 25. A delivery is a run of "to the drop" that reaches "at the drop".
  - **If any city has fewer than 50,** the count is reported and this stream is left out.
  - **Otherwise the stream is added:**
    - **The trip.** A delivered trip is its "to the pickup" run, if it reached the pickup, together with its "to the drop" run.
    - **The label.** Every moment of the trip carries the readouts' arrival target: the seconds until that run reaches its goal.
    - **When it arrives.** All of a trip's labels arrive together, at the delivery.
    - **The starts.** The same as above. A start's first D deliveries, in the order they are completed, give the labels, for D = 5, 10, 20 and 50.
    - **Evaluation.** Every moment of the delivered trips in episodes 26 to 30.
    - **Folds and bootstrap go by delivery, not by moment.**
      - The penalty is chosen by leaving out one fifth of the labelled deliveries at a time.
      - Each bootstrap draw resamples the 20 starts and the city's evaluation deliveries, both within the city.
    - **Reported.** The error in seconds; each input against raw; and raw itself against the plain mean of the labelled moments, which shows whether there is anything to win.
  - This stream is secondary throughout. Nothing has improved on arrival time before.
- **The count (2026-12-16, before any head).** Deliveries in episodes 1 to 25: Boston 269, Kyiv 240, Mexico City 150 and Sydney 275. Every city has at least 50, so the stream is added.
  - Every moment of a delivered trip has a known arrival time.
  - The evaluation episodes 26 to 30 hold 57, 46, 33 and 56 deliveries.
  - In Mexico City, four starts (17 to 20) reach fewer than 50 deliveries by the end of episode 25, the fewest being 33. At D = 50 those four starts are left out for Mexico City, and the table says so. No start anywhere falls short at D = 20 or below.

## What this test cannot show

- **The encoder is frozen** after the 29 cities, which is right for this test. The requirement set by the owner on 2026-12-16 goes further: the encoder goes on learning from what it watches in the new city (`live-learning.md`). The second page says what that would take.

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
- **Disk.** As built, `data/latent-01` holds 2.2 GB, almost all of it `train-frames.npy`, an uncompressed copy of the training frames that the encoder reads from disk. It rebuilds in about 8 s, so it can be removed between runs. The disk is 99% full.

## Afterwards

A second page, after the result and not a run: what a latent could do that no direct head can. It covers:
- imagining the same moment under another action (start, wait, or another street), checked against our paired replays;
- the drones' camera, where no hand-made row exists;
- going on learning, in the new city, from what the encoder watches there.

## Changes before the first run

These were agreed with the coordinator on 2026-12-16, before anything ran:
- **One main question** in place of the rule that allowed 48 chances.
- **PCA and the untrained encoder** must also be beaten before "what it learned by watching helps" can be said.
- **The deliveries stream.**
- **MiniMac's two texts,** each with a raw opponent holding exactly the same facts. A 64-token limit was first given and then withdrawn as wrong; see the correction under "The MiniMac-13 input".
- **MiniMac's timing shard** moved to the end of the queue, with the memory check.

## Changes after a run

Written after the encoder runs, and independent of their result:
- **MiniMac's two texts:** the coordinator's correction of the 64-token limit, the token counts, and the proposed rule for texts over 256 tokens.
- **Track A's timing shard and the cuts it set off** (2026-12-16):
  - **Speed.** MiniMac-13 loads in 11 to 15 s, at most 4.5 GB resident, with free memory at 45 to 51% before each run. On the short texts it reads 41 a second in length-sorted batches of 64; on the long texts, 8.8 a second in batches of 16. Batches of 64 did not help the long texts.
  - **Time.** At those speeds the whole delivery stream would have taken about 20 pieces on its own. So, in the order the plan gives:
    - the evaluation rows for the long text are cut to every second row, about 930 per city; the short text keeps all of about 1,900;
    - the delivery stream's moments are thinned to every fourth moment of each trip, one every 20 s, the same for every input.
  - **What it still costs.** About 66,000 short texts, about 9 pieces, and about 30,000 long texts, about 18 pieces. The long text is still over the eight pieces once rows are cut, because the 6,000 labelled moments per city cannot be cut without changing the design. It runs after the short text, which carries the main question.
  - **Long texts over 256 tokens.** 22 of the first 256 long texts had bodies dropped to fit. The count over all rows is reported with the result.
  - **The long text against the short.** Compared on the long text's evaluation rows.
  - **Scaling, changed before any head was fitted.** MiniMac's states are scaled with their 2,000 training-city rows, as written. The raw inputs, and the random map's outputs, are scaled with 50,000 training-city rows instead. 2,000 rows could leave a rare one-hot column with a tiny spread, and so with huge values in a new city, which would handicap MiniMac's opponent. The smallest spreads found with 50,000 rows: short facts 0.23, long facts 0.018, full raw row 0.0063.
  - **The full raw row** is the four frames and the pace now, repeated eight times: 392 numbers, the same row as the health checks. It is not R1's row, whose last eight columns held the paces actually taken in the next 8 s.
- **Two corrections to the plan's own text:** the length of a setting was one heavy piece, not two; and the check loss was the whole loss, not the prediction loss alone.
- **Added after Track A ran, none of it changing a fixed result:**
  - the no-skill lines for the main table: the plain rate of each start's labels for blocked, and the plain mean for progress;
  - MiniMac against the random map on the delivery stream;
  - a head on the three goal numbers alone, to test why the full raw row wins on deliveries;
  - in the ceilings, prediction against copying, because the raw prediction losses of encoders with different spreads cannot be compared.

## Result of the encoder settings (2026-12-16)

**No setting is healthy, so the test stops here, as the plan says.**
- No head was fitted.
- Seeds 2 and 3, the PCA control and the 8-bit check were not run.
- Code: `scripts/latent_few_labels.py`; results in `data/latent-01/health/`.

**Rows.** 20,000 held-back rows from the 29 training cities: episodes with seed % 7 = 3. Probes were fitted on 20,000 other training rows. The raw row's present is 0.799, so a setting needs 0.719.

| Context, width, latent, λ | Rank | Present | Share of raw | Untrained, same size |
|---|---|---|---|---|
| 4, 256, 64, 0.05 | 61.1 | 0.397 | 0.50 | 0.362 |
| 4, 256, 64, 0.2 | 63.4 | 0.431 | 0.54 | 0.362 |
| 4, 256, 64, 0.5 | 63.6 | 0.431 | 0.54 | 0.362 |
| 4, 256, 128, 0.5 | 114.9 | 0.487 | 0.61 | 0.483 |
| 4, 512, 128, 0.5 | 118.3 | 0.473 | 0.59 | 0.497 |
| 2, 256, 64, 0.5 | 63.2 | 0.483 | 0.60 | 0.449 |
| 1, 256, 64, 0.5 | 62.3 | 0.542 | 0.68 | 0.481 |
| 1, 256, 128, 0.5 | 102.1 | 0.581 | 0.73 | 0.605 |

**How the settings were picked.**
- λ = 0.5 was carried forward because it had the highest present of the first three, but only by 0.0001 over λ = 0.2.
- The last setting joined latent 128 (0.487 against 0.473 for width 512) with context 1 (0.542 against 0.483 for context 2).

**What the numbers show.**
- **Rank is not the problem.** Every setting has a rank far above 16, spreads close to 1, and a rollout that beats copying at 1 s. SIGReg keeps the latent from collapsing.
- **Present is the problem.** The best setting keeps 0.73 of what the raw row holds about the surroundings 1 s ahead. Shorter context and the wider latent helped; width 512 and λ did not.
- **Watching adds little over a random map.**
  - At latent 64, the trained encoder beats the untrained one of the same size by 0.03 to 0.07.
  - At latent 128 it is level with the untrained one, or below it: 0.487 against 0.483, 0.473 against 0.497, and 0.581 against 0.605.
- **Fact by fact.** In the best setting, training loses some facts that an untrained map keeps, and gains a little on the nearest body's position.

  | Fact | Trained | Untrained | Raw row |
  |---|---|---|---|
  | People near | 0.72 | 0.79 | 0.97 |
  | Cars near | 0.77 | 0.81 | 0.92 |
  | Nearest body ahead | 0.45 | 0.38 | 0.56 |
  | Nearest body to the side | 0.52 | 0.46 | 0.67 |
  | Free distance ahead | 0.29 | 0.49 | 0.67 |
  | Crossing open | 0.61 | 0.60 | 0.85 |
  | Distance to the crossing | 0.70 | 0.71 | 0.95 |

  The free distance ahead suffers most.
- **Every run stopped at the 4,000-step cap.** In each one, the held-back loss had improved at the last check or the one before.
  - That loss is the whole loss, prediction plus λ times SIGReg, and its SIGReg part grows with the 20,000 check rows. At λ = 0.05, 0.2 and 0.5 the best values were 2.8, 6.7 and 12.7, so the regulariser dominates it.
  - The prediction part was not recorded on its own. "Still improving" may therefore mean mostly that the latent was still growing more Gaussian, not that it was still learning to predict. One heavy chunk ran 4,000 steps in about 130 s, so seven settings reached the cap in one piece, not the two the plan expected; width 512 needed two. The plan fixed the cap and did not allow length to be chosen, so no longer run was made.

**Possible reasons, not tested.**
- The objective keeps what helps it predict its own next latent. Free distance and counts change quickly with little warning, so they may be what it drops first.
- The scaled inputs are heavy-tailed: in a sample of 50,000 training rows, the largest scaled value is 87. Such columns may take up the latent's spread.
- The runs are short: 4,000 steps of 512 rows is about 2.4 passes over the training rows.
- The probe is linear. A latent can hold a fact that a linear probe cannot read.

**The same setting scored higher before.** Context 4, latent 64 and λ = 0.05 reached a present of 0.53 to 0.55 in collapse-02, against 0.397 here. Three known differences were not followed up:
- in collapse-02 the predictor was given future paces;
- the data was different;
- the run length was different.

**What the coordinator decides next.** These checks need no training, use no setting, and use training episodes only. They come first, because they show whether 0.9 of raw could be reached at these widths at all:
- present for a PCA of the raw row to 64 and to 128 columns;
- present for the raw anchor frame alone, 96 columns.

**What each answer would mean.**
- If PCA to 64 clears 0.719, the objective throws away what a plain linear cut keeps.
- If it does not, no 64-wide setting could ever have passed.
- The context-1, latent-128 setting is wider than its 96 inputs, yet it reaches 0.58 (untrained 0.60). So the anchor-frame number matters most.

**Further possible checks, also on training episodes only:**
- the prediction loss recorded on its own;
- a probe on the route facts, to see where the spread went;
- a nonlinear probe beside the linear one;
- a longer cap, which the point above about the loss weakens.

None of these was run. The plan allowed eight settings, and they have been used.

## Track A: MiniMac's hidden state (fixed before it runs)

MiniMac's hidden state does not depend on the small encoder, so the stop above does not cover it. It is also MiniMac's own latent, which is what the requirement of 2026-12-16 is about (`live-learning.md`).

**Main question, one only.**
- **The comparison:** MiniMac-13 on the short text against "raw, exactly the same facts", on blocked at 3 s (stop Brier), at 300 labels. It needs a 95% interval pooled as above, with the same head on the same subsample.
- **Not worse:** on none of the six measures at 300 labels, at 95%.
- **Control.** The same raw facts also go through a fixed random nonlinear map to MiniMac's width of 896. The map is the untrained encoder (two layers of 256), seed 1, named now. Only if MiniMac also beats this map in the main cell, at 95%, may we say that what MiniMac learned helps. Otherwise a win means only that more features help.

**Inputs.**

| Input | Width |
|---|---|
| MiniMac-13, short text: mean of the last hidden layer | 896 |
| Raw, the short text's facts: the eleven facts, with stage and kind one-hot | 21 |
| Random map of those 21 facts | 896 |
| MiniMac-13, long text | 896 |
| Raw, the long text's facts: the anchor frame plus the three earlier speeds and paces | 102 |
| The full raw row | 392 |

- **Long text.** Accepted: while a text is over 256 tokens, its farthest whole body is dropped, and the same bodies are marked absent in its raw opponent. The number of rows and bodies dropped is reported.
- **Scaling.** MiniMac's states and the random map are scaled with 2,000 rows from the training cities, without labels.

**Secondary, with a win needing 99.4% and "worse" at 95%:**
- the long text against its raw facts and against the full raw row;
- every other label count and measure;
- **the delivery stream on the short text.** This is what the live learner on the page does. Reported for D = 5, 10, 20 and 50, as the error in seconds:
  - each input against raw with the same facts;
  - raw with the same facts against the plain mean of the labelled moments;
  - the full raw row against the plain mean.

**Rows.** All inputs are scored on the same rows.
- Labels: the first 300 moments from each of the 20 starts per city.
- Evaluation: every k-th row of episodes 26 to 30 in stream order, with k set to give about 2,000 per city.
- Delivery stream: every moment of the first 50 deliveries from each start. It is evaluated on the delivered trips' moments within the evaluation rows.

**Order and size.**
- **Timing first.** Before anything else is embedded, memory pressure is checked. Then one shard of 256 short texts and one of 256 long texts are timed. The browser engineer's page work goes first in the heavy lane.
- **If the rest would take more than eight pieces,** rows are cut in this order:
  - evaluation rows, to 1,000 per city;
  - the delivery stream's moments, thinned evenly within each trip, the same for every input;
  - D = 50.

  No fact is cut.
- **Report after A,** before B starts.

## Track B: the small encoder, after A (fixed before it runs)

**Ceilings first.** Present, on the same held-back rows, for:
- a PCA of the raw row to 64, 128 and 256 columns;
- the raw anchor frame alone, 96 columns.

Then the prediction loss on its own for the best setting (context 1, width 256, latent 128, λ 0.5), at its saved weights.

**The coordinator's reading, to be tested, not believed.**
- The stronger the regulariser, the more was kept, and an untrained map of width 128 keeps more than the trained one.
- So the part that predicts is what throws the facts away: with only the present pace, most of what the bodies do next cannot be predicted.
- And 64 numbers are fewer than the 96 of one frame.

**No second round.** Struck on 2026-12-16, before any of it ran, by a requirement set by the owner that day: an encoder should learn from what it has never seen and go on learning, so a frozen encoder is the wrong thing to tune. The ceilings stay, because they are cheap and say what to expect. What replaces the second round is `live-latent.md`, where the encoder, predictor and readout all learn during the stream.

**Not labels.** Blocked, close and progress are what the machine itself senses in the next seconds; nobody gives them. This document calls them labels, and that was wrong: "labels" here means the moments whose future the head was allowed to see. The words are kept so the plan reads as it was fixed.

**Before B.**
- Tests are added for the step functions and `probe_for`, the parts a result rests on.
- `data/latent-01/train-frames.npy` stays after B: the warm learner of `live-latent.md` with the second objective needs a pretraining run on it. It is removed when that run is done or is not ordered; it rebuilds in seconds.

## Track A: results (2026-12-16)

**What went wrong in the runs, before any number.**
- **Mexico City's delivery heads timed out** at the four-minute limit (exit 124 at 235 s, under a load of about 16) and wrote nothing. The other three cities took 134 to 193 s. The job was split into one run per delivery count, D = 5, 10, 20 and 50. The code and the rows did not change, only how many counts one run does. The four runs then finished.
- **The main heads were first fitted before the long texts were embedded,** so they held the short inputs only. Once every long text was in, all four cities were refitted with the long inputs. The short scores of the refit are identical to the first fit in every city (320 of 320 rows), as they must be: the head is closed-form, and the folds are fixed.
- **Long texts over 256 tokens.** Bodies were dropped from 1,934 of the 27,723 held-city long texts (7.0%), 3,365 bodies in all: Boston 544 rows, Kyiv 743, Mexico City 442 and Sydney 205. In the 2,000 training rows used for scaling, 91 rows lost 171 bodies.

**Main question: MiniMac-13 on the short text against raw with exactly the same facts, blocked at 3 s, 300 labels.**
- **The difference** (raw minus MiniMac, so a positive value is a MiniMac win) is −0.041 Brier, 95% interval [−0.055, −0.030]. **MiniMac is worse.**
- **Pooled Brier at 300 labels:**

| Input | Brier, blocked at 3 s | Error, progress at 3 s |
|---|---|---|
| No skill: each start's rate of blocked in its 300 labels, or its mean progress | 0.115 | 1.63 m |
| MiniMac short | 0.092 | 1.07 m |
| Raw, the same 21 facts | 0.051 | 0.66 m |
| Random map of those facts | 0.054 | 0.79 m |
| Full raw row | 0.067 | 0.87 m |

MiniMac's state does carry something: it beats no skill by 0.023 Brier. The raw facts beat no skill by 0.064.

- **Not worse on the six: failed.** It is worse at 95% on four:

| Measure | Raw minus MiniMac | 95% interval |
|---|---|---|
| Blocked at 3 s | −0.041 | [−0.055, −0.030] |
| Blocked at 5 s | −0.036 | [−0.048, −0.026] |
| Progress at 3 s | −0.41 m | [−0.50, −0.33] |
| Progress at 5 s | −0.41 m | [−0.51, −0.32] |
| Close at 3 s | −0.001 | [−0.004, 0.001], level |
| Close at 5 s | −0.001 | [−0.002, 0.001], level |

- **Control, the random map: failed as well.** The map's difference minus MiniMac is −0.038, interval [−0.051, −0.026]. The same 21 facts through an untrained map to 896 numbers beat MiniMac's hidden state. It is also worse than the map on blocked and progress at both horizons.
- **Effective rank on the evaluation rows:**

| Input | Rank |
|---|---|
| MiniMac short | 60 to 89 |
| Random map (at most 256 by construction) | 48 to 76 |
| Raw short | 12 to 13 |
| Full raw row | 176 to 213 |

- **Verdict:** MiniMac-13's hidden state of the short text does not earn its place as an input for few labels in a new city.
  - **What the test showed:** a ridge head with up to 300 labels reads less about blocked and progress from the mean state than from the 21 numbers the text was written from, or from a random map of them.
  - **What it did not show:** that the state lacks the information. A larger head, more labels or another pooling might read more.

**Secondary, where a win needs 99.4% and "worse" means the whole 95% interval is on the worse side.**
- **MiniMac short against raw short, at every other count:** worse on blocked at 3 s at 20, 50 and 100 labels (−0.025, −0.026, −0.029), and worse on blocked and progress at both horizons at each count.
- **The long text against its raw facts** (anchor frame plus the earlier speeds and paces, with the same bodies absent):
  - level at 20 labels on blocked at 3 s (+0.001);
  - not a win at 50 or 100;
  - worse at 300, at −0.015 [−0.030, −0.005];
  - worse on progress at every count.
  - Pooled Brier at 300: MiniMac long 0.072, raw long 0.057.
- **The long text against the full raw row:**
  - at 20 labels, blocked at 3 s is a win, +0.011 [0.004, 0.018] at 99.4%. But it is worse on progress at 5 s and on close at both horizons, so it does not earn;
  - level at 50, 100 and 300 on blocked at 3 s, and worse at 300 on blocked at 5 s and on progress.
- **The long text against the short text,** both MiniMac, on the long text's evaluation rows:
  - at 20 labels, a win with nothing worse: +0.022 [0.011, 0.036];
  - at 50, 100 and 300 the long text is ahead (+0.008, +0.012, +0.020) but not at 99.4%. It is worse on close at 3 s at 100 labels and on close at 5 s at 300.
  - The whole frame is better read than the eleven facts, but it is still not as good as the frame's numbers.
- **The full raw row against the short facts:** the full row is worse on blocked at 3 s at every count (−0.014 at 20, −0.017 at 300). This is the same pattern as R1: with few labels, the 392 numbers cost more than they give.

**The delivery stream on the short text,** as the error of the seconds to arrival, with the two-way interval over starts and evaluation deliveries at 99.4%:

| D | Plain mean | Raw short | MiniMac short | Random map | Full raw row |
|---|---|---|---|---|---|
| 5 | 183 s | 151 | 148 | 145 | 40 |
| 10 | 183 s | 148 | 142 | 140 | 32 |
| 20 | 183 s | 145 | 137 | 135 | 29 |
| 50 | 183 s | 144 | 132 | 131 | 26 |

- **MiniMac short against raw short:** ahead by 2.9 s at D = 5, [−0.3, 6.3], which is not a win. It wins at D = 10, 20 and 50: 5.6 s [2.0, 10.2], 8.4 s [4.0, 13.6] and 12.2 s [7.0, 19.0].
- **But the random map wins by as much** at every D: 6.2, 7.8, 10.1 and 12.9 s. Added after the run, not fixed before it: MiniMac against the map is −3.3, −2.2, −1.7 and −0.7 s, each interval across zero. By the rule fixed for the main cell, MiniMac's delivery win means only that more features help.
- **Raw short against the plain mean:** wins at every D, by 32 to 39 s.
- **The full raw row against the plain mean:** wins at every D, by 143 to 157 s. The full row is 111 to 118 s better than the short facts.
  - **Why, checked after the run:** the short text carries no distance to the goal; the full row and the long text do. A head on the three goal numbers alone (ahead, side and left) errs by 24.3 s at D = 50. That is 1.8 s better than the full row, [0.7, 2.9] at 99.4%, and 119 s better than the short facts.
  - The delivery stream was fixed on the short text, so the long text was not tried on it.
- **Mexico City at D = 50:** 16 starts, because starts 17 to 20 reach fewer than 50 deliveries, as said before the run.

**What this leaves.**
- MiniMac-13 reads the moment's text, but a head with few labels gets less from its mean hidden state than from the numbers the text was written from, and less than from a random map of those numbers.
- Reading the whole frame helps, but it does not close the gap at 300 labels.
- Nothing here supports feeding MiniMac's hidden state to a head in place of the numbers. The eye page in `live-latent.md` starts from that state, so this result counts against building it as planned. It remains possible that the page's last-token state, or a predictor trained on the state, behaves differently; nothing here measured either.

## Track B: the ceilings (2026-12-16)

These are on the same held-back rows and the same probe as the encoder settings. Raw present is 0.799, and the health mark is 0.719.

| Input | Columns | Present | Effective rank |
|---|---|---|---|
| PCA of the raw row | 64 | 0.675 | 60 |
| PCA of the raw row | 128 | 0.695 | 115 |
| PCA of the raw row | 256 | 0.789 | 215 |
| Raw anchor frame alone | 96 | 0.802 | 6.7 (unscaled) |

- **PCA of 64 or 128 columns does not pass the mark; 256 does.** This is not a ceiling on width. PCA keeps the directions of most variance, which are not the directions of the facts.
- **The anchor frame alone, 96 numbers, keeps as much as the whole raw row,** and passes. The facts one second ahead are mostly the facts now. So a latent of 96 or 128 is wide enough in principle.
- **So the trained encoders' 0.49 to 0.58 is not explained by width.** They lose what a plain copy of the anchor frame keeps.

**The prediction loss on its own,** for context 1, width 256, latent 128 and λ 0.5, at the saved weights, on 4,096 held-back rows:
- **As fixed:** trained 0.442, untrained 0.037.
- **Added after the run,** because the raw numbers cannot be compared: the untrained encoder's latents have a variance of 0.004, and the trained one's 1.05.

| Encoder | Prediction against copying the latent now | Prediction error as a share of the latent's variance |
|---|---|---|
| Trained | 0.70 | 0.42 |
| Untrained | 9.9 (the predictor is far worse than copying) | 9.7 |

- **Reading the coordinator's hypothesis,** that the predicting part discards the facts:
  - The trained predictor removes only 30% of what copying gets wrong. 42% of the latent's variance is left unpredicted, with only the pace now to go on.
  - This fits the hypothesis, but it does not prove it.

## Checking track A's code, and why it lost (fixed 2026-12-16, before either runs)

**The code check.**
- **Tests on made-up rows with a known answer** cover the stored states, the features, the scaling, the main heads, the delivery heads, the verdict step, the PCA ceiling and the ceilings.
  - **One planted case:** a hidden state built as the 21 facts turned by a fixed rotation into 896 columns.
    - Without noise, the same code never calls it worse, and every measure's difference is under 0.003.
    - With noise of 0.01 per column, it calls the planted state worse on progress by 0.0012 m and better on blocked at 5 s and on close by about 0.002. Every difference is under 0.003, and Track A's gaps were 0.04 Brier and 0.4 m. The "worse" rule has no smallest size, so with made-up rows that vary this little between starts, it can flag differences far below anything that matters.
  - **A state of pure noise** is called worse on blocked at 3 s.
- **An independent recount of the main cell:** blocked at 3 s, 300 labels, all four cities, MiniMac short against raw short.
  - It is done by `scripts/check_main_cell.py`, which shares no code with the first count apart from reading the files. Its ridge is scikit-learn's.
  - If the two differ by more than 0.002 Brier in either input or in the difference, the work stops there and is reported.

**Why it lost: reading the facts back out of the state (secondary).**
- **Fitted on the 2,000 training rows:**
  - For each of the 21 facts, a ridge reads the fact from MiniMac's short-text state, scaled as in Track A.
  - The penalty for each fact comes from the same grid, by five folds of contiguous rows over the 2,000 training rows. The ridge is then fitted on all 2,000.
  - R² is taken on each held city's evaluation rows and reported as the mean of the four cities. A fact that does not vary is reported as none.
  - The random map is read the same way, beside it.
- **Fitted on each start's first 300 labels in the held city** instead, with the main heads' folds, R² on the same evaluation rows, averaged over starts and cities.
- **How to read it.**
  - High R² from 2,000 rows but low from 300: the facts are in the state, and 300 labels are too few to get them out.
  - Low from both: the numbers never get into the state in a form a linear head can read.

## The code check and the read-back: results (2026-12-16)

**The code check passes.**
- The tests on made-up rows pass as described above. That includes the planted state, which is never called worse without noise, and pure noise, which is called worse.
- **The independent recount agrees to every printed digit.** `scripts/check_main_cell.py` uses scikit-learn's ridge and its own reading of the frames, and gives MiniMac 0.092292, raw 0.050895, and a difference of −0.041397. The first count gave the same three numbers; they differ only after the thirteenth decimal.

| City | MiniMac | Raw | Raw minus MiniMac |
|---|---|---|---|
| Boston | 0.1304 | 0.0738 | −0.0566 |
| Kyiv | 0.0681 | 0.0498 | −0.0183 |
| Mexico City | 0.0983 | 0.0374 | −0.0608 |
| Sydney | 0.0724 | 0.0425 | −0.0299 |

**Why it lost: the facts are in the state, but six minutes of labels cannot get them out, and four of the facts blocked depends on stay faint even with varied rows.**

R² of each fact read back on the held cities' evaluation rows.
- Six of the nine stages never vary on the moving moments and are left out.
- For the 300 labels (20 starts × 4 cities) and the 300 varied training rows (20 draws, scored on each of the 4 cities), each cell gives mean / median / share of fits below zero.

| Fact | 2,000 training rows: MiniMac | 2,000: random map | 300 labels: MiniMac | 300 labels: random map | 300 varied rows: MiniMac | 300 varied: random map |
|---|---|---|---|---|---|---|
| stage 1 | 1.00 | 1.00 | −0.38 / −0.24 / 68% | 0.32 / 0.76 / 20% | 1.00 / 1.00 / 0% | 0.99 / 1.00 / 0% |
| stage 3 | 1.00 | 1.00 | 0.48 / 0.66 / 17% | 0.03 / 0.09 / 26% | 1.00 / 1.00 / 0% | 0.99 / 1.00 / 0% |
| stage 7 | 1.00 | 1.00 | −0.56 / −0.62 / 97% | −0.56 / −0.62 / 97% | 1.00 / 1.00 / 0% | 1.00 / 1.00 / 0% |
| speed | 1.00 | 1.00 | 0.83 / 0.90 / 1% | 0.95 / 0.96 / 0% | 1.00 / 1.00 / 0% | 0.99 / 1.00 / 0% |
| pace | 1.00 | 1.00 | −1.54 / −0.49 / 66% | 0.87 / 0.97 / 1% | 0.98 / 0.98 / 0% | 0.99 / 0.99 / 0% |
| crossing distance | 1.00 | 1.00 | 0.58 / 0.84 / 14% | 0.71 / 0.83 / 3% | 0.99 / 1.00 / 0% | 0.99 / 0.99 / 0% |
| crossing open | 1.00 | 1.00 | 0.70 / 0.87 / 5% | 0.94 / 0.96 / 0% | 0.99 / 1.00 / 0% | 0.99 / 1.00 / 0% |
| free space ahead | 0.90 | 1.00 | −3.96 / −0.57 / 64% | 0.75 / 0.89 / 1% | 0.41 / 0.41 / 14% | 0.98 / 0.99 / 0% |
| people near | 0.87 | 1.00 | −4.08 / −1.83 / 91% | 0.55 / 0.72 / 24% | 0.68 / 0.76 / 3% | 0.98 / 0.99 / 0% |
| cars near | 0.99 | 1.00 | −7.22 / −2.49 / 70% | 0.95 / 0.97 / 0% | 0.93 / 0.94 / 0% | 0.99 / 1.00 / 0% |
| nearest is a person | 1.00 | 1.00 | 0.69 / 0.93 / 24% | 0.71 / 0.95 / 24% | 1.00 / 1.00 / 0% | 0.99 / 0.99 / 0% |
| nearest is a car | 1.00 | 1.00 | 0.88 / 0.91 / 0% | 0.96 / 0.97 / 0% | 1.00 / 1.00 / 0% | 0.99 / 1.00 / 0% |
| nearest is a machine | 1.00 | 1.00 | 0.65 / 0.81 / 10% | 0.95 / 0.96 / 0% | 0.99 / 0.99 / 0% | 0.99 / 1.00 / 0% |
| nearest, ahead | 0.98 | 1.00 | −8.10 / −5.30 / 86% | 0.96 / 0.96 / 0% | 0.86 / 0.87 / 0% | 0.99 / 1.00 / 0% |
| nearest, to the side | 0.93 | 1.00 | −3.83 / −1.38 / 80% | 0.78 / 0.88 / 3% | 0.53 / 0.76 / 16% | 0.97 / 0.99 / 0% |

**What the read-back shows.**
- **From 2,000 varied training rows,** a linear read-out recovers almost every fact from MiniMac's state, so MiniMac does read the numbers in its text. The weakest are people near (0.87), free space ahead (0.90) and the nearest body's side offset (0.93).
- **From 300 varied rows,** MiniMac still gives back the stage, speed, pace, crossings and the nearest body's kind. But four numbers that blocked depends on fall:
  - free space ahead, 0.41;
  - side offset, 0.53 (median 0.76);
  - people near, 0.68;
  - distance ahead, 0.86.
  The random map keeps every fact at 0.97 or above. So with 300 rows, however varied, MiniMac holds these four too faintly to read.
- **From the 300 labels** (about six minutes of one episode), MiniMac's read-out collapses well below zero on those four numbers and on pace. Most of its fits fall below zero, and the medians show this is not set by a few starts. The random map's fits mostly stay above zero.
  - **The gap between 300 varied rows and 300 labels is narrowness.** Six minutes of one episode leave many directions of MiniMac's state unpinned, and a head fitted on them swings on other episodes. This explanation is probable, not tested.
  - **The stage 7 row is an artefact,** for both inputs. Stage 7 never varies within one start's labels, so the read-out predicts the label mean, and both inputs get the same −0.56. Stage 1 is partly the same.
- **What this means for Track A.** Two things cost MiniMac the main cell:
  1. Its state holds the free space, the people count and the side offset faintly, so even 300 varied labels read them poorly.
  2. Six minutes of labels are narrow, and its wide state turns that narrowness into wild heads.
  A read-out fitted once on varied rows recovers most facts, but it only gives back numbers we already have. It would be a cost paid before the first live step.

**The refactor is checked against the published numbers.** The main heads for Kyiv were rerun with the refactored code; the new file is identical to the stored one. The proof tests cover the refactored functions, and the published numbers came from the code before the refactor.

**What the independent recount covers.** It checks the heads, the folds, the scaling and the scoring. It does not check the selection of rows or the embedding. The read-back supports that the states line up with their rows: from 2,000 rows, every fact reads back at 0.87 or above, which would not happen if states and rows were shuffled.
