# Learning the latent live

The question was whether a JEPA encoder that learns live from each delivery stream, with no training run first, holds more of what a readout needs to forecast the simulator than learning from the raw numbers does. No latent beat raw learning from the same numbers: not in stage one, not in two tries on a question where the past matters (whether a closed crossing ahead opens within 5 s), and not when the encoder was trained on the labels themselves; a hand-made count table beat every network learner, the oracle given the closed count included, by at least 0.05 in Brier (the page's running ridge, given the count after the reopening, came 0.011 behind it). The last version, built to remove a handicap found afterwards (watched latents about 15 times larger than the untrained twin's, with nothing rescaling them for the readout), stopped at its gate: neither its planned readout nor any of three range encodings brought even the oracle within 0.01 of the table, so the encoder never ran on the fresh streams. Watching has therefore not been shown to help, since the watched encoder ended level with its untrained twin or behind it depending on the rate, and it has not been ruled out, since the comparison without that handicap was never reached. The one-page summary is `docs/live-latent-summary.md`; what follows is the full record in the order it happened, each number with its baseline.

**Words used here.** The work was done by AI agents taking turns on one shared machine. The *coordinator* is the agent that directed the work, set the marks and ruled on changes; "as ordered" means as it decided. The *browser engineer* is the agent that built the web page. The *heavy lane* is the single queue on that machine for jobs that use Python, the GPU or model weights; its jobs ran one at a time, in pieces of at most four minutes.

**Reopened on 2026-12-17.** The gate of the next version tested the readout's optimiser, and it could stop the candidate, so the encoder was never measured in that version. Such a gate stays as a reported check, but it no longer keeps the candidate and its twin from running. The results and stop notes above and below stay as they were, as history; nothing old is scored again into a pass.

**Status: stage one ran on 2026-12-16. Cold failed question 1, so stage two has not started. The plan below was fixed before any run; results are at the end, with any change after a run listed and its reason given.**

**After Track A and the ceilings ran, before this plan was reported** (see `latent-few-labels.md`):
- **The latent stays at 128.** The ceilings do not argue for a wider one. PCA to 128 columns falls short of the mark (0.695 against 0.719), but the raw anchor frame's 96 numbers pass (0.802). PCA keeps variance, not facts. The coordinator decided against 256.
- **The eye page is not built.** Track A counts against it.

**Changed on 2026-12-16, before any run of this plan: the cold learner is the case that counts.**
- **The candidate.** The cold learner is the named candidate everywhere.
- **Question 4** becomes cold against raw learning live; warm against raw is secondary.
- **Choices.** Every choice is made for the cold learner. Warm takes them over and chooses only its own rate.
- **The main figure** is cold's learning curve.
- **Two stages.**
  - **Stage one needs no pretraining.** It runs cold and its opponents on both the unswitched and the switched streams.
  - **Stage two** only asks whether a head start helps, and it comes after the stage-one report. If cold fails question 1, stage two does not start. Instead, the report says why, from the health, the scaling in the first minutes, the rate and the thin early replay, because the learner then needs repair, not a head start.

## Why this replaces the frozen encoder

- **Requirement, set by the owner on 2026-12-16:**
  - The purpose of JEPA is to learn from observations it has never seen.
  - It should be able to start without ever having been exposed to anything.
  - Earlier training only helps it learn and adapt better.
- **The few-labels plan did the opposite.** It froze the encoder after 29 cities.
- **What this means for the earlier work:**
  - Track B's second round of settings for a frozen encoder is dropped.
  - Its ceilings (PCA to 64, 128 and 256, and the raw anchor frame) stay. They are cheap, and they tell us what to expect.
  - Track A, MiniMac's hidden state, goes on as ordered.

## These are not labels

Blocked, close and progress are what the machine itself senses in the next seconds. Nobody gives them. The earlier documents wrongly called them labels.

| Measure | What the machine senses in the next k seconds |
|---|---|
| Blocked | in at least one second, its own speed is under 0.2 m/s while its own pace asks it to move |
| Close | in at least one second, a body it senses is within 1.0 m |
| Progress | the distance its own speed covers |

- **Hidden state.** None of the three uses any of the simulator's hidden state. The one privileged field, `crossing_change`, is not read.
- **Each is known k seconds later,** so the stream is its own teacher. Arrival, the seconds until the next stop, is the same: it is known when the stop is reached.
- **What is ours** is only the definition of the question: 0.2 m/s, 1.0 m and k. It does not give the answer, which is learned.

## The stream

- **Source.** The recordings in `data/motion-02` have one row a second for each machine. The readouts cache keeps only an anchor every 5 s, so it cannot be used for this.
- **Starts.** Episodes 1 to 20 of each held city are the 20 starts: Boston, Kyiv, Mexico City and Sydney.
  - The shortest of these 80 episodes has exactly 3,600 rows, in Kyiv and Mexico City; the longest has 4,796.
  - So 60 minutes fit inside one episode for every start, and no two starts share an episode.
- **Order.** The four machines are interleaved by second, as in `live_stream`. At watched second t, each machine's frame for t arrives. One learner serves all four machines.
- **End.** The stream stops at second 3,600. A moment whose future runs past that second is neither scored nor learned from.
- **Moments.**
  - The encoder and predictor learn from every second.
  - The readout learns, and is scored, only on moments in the moving stages (1, 3 and 7), as in the readouts test.
- **Blocked is rare.** The base rate at 3 s, over the moving moments in the readouts cache: Boston 0.22, Kyiv 0.077, Mexico City 0.145, Sydney 0.066. A ten-minute window of one start holds a few hundred blocked moments.

## The timing rule

1. At second t, each machine's moment at t is encoded. Its forecast is made with the weights as they stand before the step of second t.
2. A forecast for k seconds is scored at t + k, once its future has been sensed.
3. A moment joins the learning pool at t + 8, once every horizon up to 8 s has been sensed. The same rule holds for every part and every learner.
4. **The batch for second t** comes only from the pool:
   - the four newest entries, one per machine, which are the moments of t − 8;
   - 28 drawn evenly from the older entries of the same stream. This is the machines' own past. Nothing later than t is ever read.
5. **One Adam step per watched second** for every part that learns, with a batch of 32.

## The learner

- **Encoder:** c frames of 96 numbers → 256 → 256 → latent 128. The context c is chosen on the tuning streams, from 1 and 4.
- **Predictor:** the latent and the pace now → 256 → 256 → 128. It is rolled from 1 to 8 s with the pace now, as in the encoder settings.
- **Readout:** latent → 64 → 6 outputs, for blocked, progress and close at 3 and 5 s.
  - The four chances go through a sigmoid. Everything is trained on squared error, which for the chances is the Brier score.
  - The readout reads the latent with its gradient stopped, so the encoder learns only by watching. Otherwise the comparison with the raw readout would set a bigger supervised network against a smaller one.
- **Scaling.**
  - The cold learner, the raw readout and the untrained encoder use a running mean and spread of what that learner has seen so far.
  - The warm learner keeps the 29-city scaling it was trained with, because its weights assume it.
- **λ stays 0.5,** and the sizes stay at width 256 and latent 128, the best for keeping the scene among the frozen settings. There is no size search.

## Two objectives, side by side

The frozen result suggests that predicting only in the latent lets facts go. On the best setting, free space ahead was kept at R² 0.29 against 0.67 for raw. So both objectives run:

- **(i) Latent only:** (1 − λ) × prediction + λ × SIGReg, as in the encoder settings.
- **(ii) Latent and sensed:** (i), plus μ × the squared error of a decoder, latent → 256 → 96. The decoder reads each predicted latent and predicts the frame that will be sensed at that horizon, scaled as the input is. μ is chosen on the tuning streams, from 0.1 and 0.5.

**The main cells use (ii),** because of that result. (i) is reported beside every cell, marked secondary.

## Three starts

| Start | Encoder and predictor at minute 0 | During the stream |
|---|---|---|
| Cold | random weights from the start's seed; nothing seen before | learn |
| Warm | trained by watching on the 29 training cities | go on learning by the same rule |
| Warm, frozen | the same trained weights | never change |

- **Every readout starts from random weights,** from a seed fixed for each start and shared by every learner. "Warm" means the encoder and predictor only; a readout trained on 29 cities would be a different question.
- **What warm needs:**
  - **Objective (i):** the encoder trained earlier, if the tuning picks context 1 or 4 at width 256 and latent 128. Both exist, at λ 0.5: `c1-w256-l128-r0.5` and `c4-w256-l128-r0.5`.
  - **Objective (ii):** no such encoder exists. It needs a pretraining run on the 29 cities, with the decoder, in pieces with the same 4,000-step cap. That run is for the coordinator to order.
  - So `data/latent-01/train-frames.npy` stays until it has run.

## Opponents on the same stream, by the same rule

- **Raw, learning live:** the same readout on the raw numbers of the same context, c × 96 plus the pace, with running scaling. Its learning rate is chosen separately on the tuning streams, so each input gets its own best rate.
- **Untrained, frozen:** an encoder with random weights from the start's seed, never updated. The same readout learns on top of it.
- **Constant velocity,** which does not learn:
  - blocked: the share of the last 4 s in which the machine was blocked (the readouts test's baseline);
  - close: the closest approach if the machine and every body keep their velocity;
  - progress: speed × k.
- **Plain rate, learning live:** the mean of each measure over the pool so far. This is for context only, and nothing is claimed for it.

## The questions, with each cell named now

**Common to all four:**
- blocked at 3 s, scored by the Brier score of each forecast as it was made;
- the four new cities, with 20 starts each, paired by start;
- a 95% stratified bootstrap over starts within each city, with 10,000 draws, pooled as the mean of the four city means;
- every learner on objective (ii), with the context, rate and μ chosen for the cold learner.

**Windows.**
- "At 60 minutes" means the Brier over moments anchored in watched seconds 3,000 to 3,591.
- "Over the first 30 minutes" means the Brier over moments anchored in seconds 0 to 1,799, each moment weighted equally.

**"Worse"** means the whole 95% interval lies on the worse side.

**Stage one answers questions 1 and 4:**
- **Question 1: does it learn from nothing?** Cold at 60 minutes, against constant velocity and against the untrained frozen encoder. It must beat both.
- **Question 4: is the latent worth having, for a learner that starts from nothing?** Cold against raw learning live, at 60 minutes, at 95%.

**Stage two answers questions 2 and 3,** and only asks whether a head start helps:
- **Question 2: does earlier training help it learn?** Warm against cold over the first 30 minutes, which warm must win. And warm must not be worse at 60 minutes.
- **Question 3: does going on learning matter?** Warm against warm frozen, at 60 minutes.

**Secondary, where a win needs 99.4%:**
- warm against raw learning live, at 60 minutes (stage two);
- (ii) against (i), for cold (stage one) and for warm (stage two), at 60 minutes;
- the other five measures;
- each ten-minute window.

**The main figure: cold's learning curve,** which is descriptive and not a fifth question.
- The Brier of blocked at 3 s in each five-minute window, from minute 0 to 60.
- Cold is drawn beside raw learning live, the untrained frozen encoder, constant velocity and the plain rate. Each line is pooled over the four cities and 20 starts.
- The figure names the first five-minute window from which cold is better than constant velocity and stays better in every later window. "Better" here means the pooled mean only, with no interval.

**Health, watched during the stream.**
- Every watched minute, the effective rank and the spread (the mean standard deviation per dimension) are taken over the latents of the last 1,024 pool moments, under the current weights.
- A collapse is reported at the first minute the rank falls below 16, with the spread beside it.

## The world changes half way

- **The stream.** A second stream for each start: minutes 0 to 30 come from city A's episode with that start's number, and minutes 30 to 60 from city B's. The learner is not told.
  - **Stage one** runs it for cold, raw learning live and the untrained frozen encoder, with constant velocity and the plain rate beside them. What a learner that started from nothing does in a new city is part of the same question.
  - **Stage two** adds warm and warm frozen.
  - The pairs are Boston → Kyiv, Kyiv → Mexico City, Mexico City → Sydney and Sydney → Boston.
  - The pool keeps A's moments, because they are its own past.
- **Recovery** is the number of minutes after the switch until the learner's Brier over the last 5 minutes is at or below its reference.
  - **Reference:** the same learner's Brier in minutes 20 to 30 of the unswitched stream in city B, for the same start. This is the error it reaches after the same time watching that city.
  - **The error before the switch** is reported beside it, but it is not the reference. The cities differ too much: uninformative Brier is about 0.17 in Boston and 0.06 in Sydney. Against it, Boston → Kyiv would recover at once and Sydney → Boston never.
  - **Censoring.** A start not back within 30 minutes is recorded as "not back".
  - **Reported** for each learner: the median minutes with a 95% bootstrap interval, and the share not back. This is descriptive; it is not one of the four questions.

## Choices: on the tuning streams, never on the four new cities

- **Tuning streams:** episode 3, which is held back from the encoder's training because 3 mod 7 = 3, from each of the first 12 training cities in alphabetical order. These are Amsterdam, Bangkok, Barcelona, Beijing, Berlin, Cairo, Chicago downtown, Hong Kong, Las Vegas, Los Angeles, Miami and Moscow.
- **The criterion** is the Brier of blocked at 3 s over minutes 30 to 60.
- **Choices,** all made for the cold learner, in this order, each fixed before the next:
  1. learning rate and context for the cold learner on objective (i): rate from 3e-4, 1e-3 and 3e-3, and context from 1 and 4;
  2. μ for (ii), from 0.1 and 0.5, at that rate and context;
  3. the learning rate for the raw readout and for the untrained frozen readout, each from the same three rates (stage one);
  4. warm takes over the context and μ and chooses only its own rate, from the same three (stage two).
- **No stopping anywhere.** Every run goes the full 60 minutes.

## Size of the runs

- **Stage one:**
  - the test that one batched step equals 20 separate ones;
  - the first timed piece;
  - choices 1 to 3;
  - then cold on both objectives, raw learning live and the untrained frozen encoder, on the unswitched and the switched streams of the four new cities.
  - Constant velocity and the plain rate cost nothing.
- **Stage two:**
  - the pretraining run for warm (ii), with stage one's context, rate and μ, under a 4,000-step cap;
  - then warm's rate;
  - then warm and warm frozen on both objectives, on both kinds of stream.
- **Batching.** The 20 starts of a city run as one batched model, with each start keeping its own weights. A test must show that one batched step equals 20 separate steps before anything runs.
- **Count:** for each city and each kind of stream, 4 learners × 3,600 batched steps in stage one and 4 more in stage two. The tuning is about 14 runs of 3,600 batched steps, plus the pretraining run.
- **Time.** This is likely two to three hours of the heavy lane, in pieces of four minutes. The first piece measures a batched step, and the plan is resized if the estimate is wrong. The browser engineer's page work keeps first place in the lanes.

## Cost on the page

The page needs one learning step a second, in a browser worker. `scripts/live_latent.js` is a plain JavaScript learner: encoder, predictor rolled to 8 s, the five future encodings, SIGReg, decoder and readout, forward and backward, with Adam.
- Its gradients match finite differences.
- The readout moves no weight of the encoder.
- `scripts/live_latent_cost.mjs` times it.

**Per step, one learner, timed in Node v24.13.0** on one thread, on this Mac, with Float64Array. Both sizes were measured in the same run at 21:15, under a load of about 4.5. Each cell gives millions of multiplies (counted from the layer sizes), then the median milliseconds.

| Latent | Context | Objective | Batch 8 | Batch 16 | Batch 32 |
|---|---|---|---|---|---|
| 128 | 1 | latent only | 44 M, 50 ms | 88 M, 93 ms | 176 M, 175 ms |
| 128 | 1 | latent and sensed | 51 M, 56 ms | 102 M, 106 ms | 203 M, 201 ms |
| 128 | 4 | latent only | 55 M, 59 ms | 109 M, 110 ms | 218 M, 213 ms |
| 128 | 4 | latent and sensed | 61 M, 79 ms | 123 M, 150 ms | 246 M, 293 ms |
| 256 | 1 | latent only | 62 M, 69 ms | 124 M, 132 ms | 249 M, 251 ms |
| 256 | 1 | latent and sensed | 73 M, 82 ms | 146 M, 150 ms | 292 M, 331 ms |
| 256 | 4 | latent only | 73 M, 97 ms | 146 M, 181 ms | 291 M, 351 ms |
| 256 | 4 | latent and sensed | 84 M, 108 ms | 167 M, 202 ms | 335 M, 391 ms |

- **SIGReg** adds 279,000 cosines and sines per step at batch 32, for either size.
- **Speed.** That is about 0.8 to 1.0 billion multiplies a second. An earlier run at 10:23, under less load, reached 1.3 to 1.4.
- **The planned setting** (latent 128, context 4, latent and sensed, batch 32) takes 293 ms of each second here; batch 16 takes 150 ms. A machine three times slower still fits batch 16.
- **Memory.**
  - Weights, with Adam's two moments, for latent 128, context 4 and the decoder: about 396,000 numbers × 3 × 8 bytes, which is 9.5 MB.
  - An hour of the four machines' frames: 4 × 3,600 × 96 × 8 bytes, which is 11 MB.
- **WebAssembly.** The kernel, `scripts/minimac_kernel.rs` in the main tree, exports one function, `project`: an 8-bit matrix times a float vector, forward only. Learning needs float matrix products both ways. That would be a new export, so plain JavaScript comes first, as timed.
- **The JavaScript is not used in the experiment.** It uses the tanh form of GELU, while the trained encoders use the exact form. Before warm weights move to the page, a check on the same moments must show they give the same latents.

## What could go wrong

- **A cold learner's scaling jumps in the first minutes,** so the latent targets move. The health watch is there for this.
- **Early replay is thin.** In the first minutes the 28 old moments repeat a few moments many times. This is scored as it happens, so it shows in the first windows.
- **One window, one episode.** Minutes 50 to 60 depend on that episode's late traffic. All learners see the same moments, and the pairing by start removes most of it.
- **Warm differs from cold in two ways,** its weights and its scaling, and the questions cannot separate them.
- **One learner serves four machines,** and any difference between machines is ignored.
- **The event definitions are ours.** Only the answers are learned. The safety limits are not touched.

## Second page: MiniMac-13 as the eye (no run yet)

**Track A has run, and it counts against this page.** MiniMac-13's mean hidden state of the short text is worse than the 21 raw facts it was written from, at blocked and progress at both horizons, and worse than a random map of those facts. The page below is kept as a description of what it would take, as asked. It should not be built unless the state the page would use, the last token's or a learned one, first beats the raw facts on the same test.

**What it is.**
- MiniMac-13's weights stay as they are. Each second, it reads one machine's moment as the short text (at most 62 tokens) and gives a hidden state h of width 896.
- Only a small predictor learns live: h at t + 4 from h at t and the action at t, go or wait. In other words, "what will my state be if I go, and if I wait".
- **Its target cannot collapse.** The target is MiniMac's own state of the later moment, and it does not move as the predictor learns.

**Timing.**
- One look takes about a second on the page, so one machine is read each second, in turn. Each machine is then read every 4 s.
- So the horizon is 4 s, the next look at the same machine, not 3 s. If the page reads a single chosen machine every second instead, the horizon can be 3 s.

**The action.** It is what the machine did: go if its pace at t is above zero, otherwise wait.
- The recordings explore, so both actions occur in similar moments. The share of each is to be counted before anything is built.

**The predictor.**
- It is residual, so copying is where it starts: h(t+4) = h(t) + f(h(t), action), with f of width 897 → 256 → 896.
- It uses replay and Adam, one step per look. That is about 0.46 M multiplies forward per look, which is small next to the look itself.

**How it would be judged,** in the four held cities over 20 starts, prequentially, with 95% paired intervals:
- **The state.** The action-conditioned predictor must beat copying, h(t+4) ≈ h(t), and an action-blind predictor of the same size. It is scored by squared error on scaled states.
- **What the state carries.** A readout learns live from h to blocked within the next 3 s. Applied to the imagined state for the action taken, it must do as well as the same readout on the real later state.
- **The action not taken** cannot be scored from recordings. Only its consistency is checked: for instance, whether imagined "wait" states forecast less progress.
- **Choosing go or wait** from imagined states is later work. It needs a value of a state, which this page does not build.

**What it would take.**
- **The pooled state.**
  - The page's `forward` in `minimac_web.js` returns the last token's state after the final norm, and refuses more than 128 tokens in one call.
  - Track A measures the mean over all tokens of the same final-normed layer, in fp16, from the full checkpoint.
  - So the page must return the mean (it already computes every position), or Track A must be repeated on the last token's state.
  - The page's 8-bit states must also be compared with fp16's on the same texts before A's result is trusted on the page.
- **The text.**
  - The short text builder in `src/world/row_text.py` must be ported to JavaScript, with a test that the two give the same string on 1,000 rows.
  - The short text fits the 64-token limit; the long text does not.
- **Learning.** The predictor and its learning step must be written in JavaScript, on the same core as `live_latent.js`.
- **Memory.** MiniMac-13 must stay within the page's 1.1 GB limit, with the learner beside it.

**What could go wrong.**
- **A's result may not transfer to the page.** Three things differ: the mean against the last token, fp16 against 8-bit, and a fixed head against a live one. And if MiniMac's short-text state loses to the raw facts in A, the eye starts with less than the numbers.
- **Copying may be very hard to beat.**
  - The texts of nearby moments are close, so their states are too, and the learning signal is small.
  - The text rounds to tenths and whole metres. So over 4 s the text, and with it h, is often exactly the same.
- **Few looks.** An hour holds about 900 looks per machine, for an output of 896 numbers. The residual form, the small width and weight decay are the defences against overfitting.
- **The go/wait threshold is ours,** while the pace itself is continuous.
- **Latency.** A look takes about a second, so the state is a second old when it is ready. At a 4 s horizon, this is tolerable.

## Fixed before the first live run (2026-12-16)

The plan left these open. They are fixed here before any tuning or held-city stream runs.

**The stream.**
- **Spacing.** The recordings' rows are one second apart. This was checked on the time column of three episodes.
- **Shared definitions.** Blocked, close and progress use `readout_targets`, constant velocity uses `baseline_columns`, and the frames use `frame_inputs`, run on the per-second rows. So the events are Track A's.
- **The switched stream.** Minutes 30 to 60 are city B's own minutes 30 to 60, rows 1,800 to 3,599. After the switch, the switched learner sees the same moments, at the same seconds, as the learner that watched B from the start.
  - A moment whose context or future crosses the switch is neither scored nor learned from. City A's moments run to second 1,791, and B's start at 1,803.
- **Running input scaling** covers every frame seen up to and including second t, from all four machines.

**The batches.**
- **"Drawn evenly"** means drawn uniformly at random, with replacement, from the older entries.
  - While the pool has no older entries, the draws come from the newest.
  - A newest slot whose machine has no moment at t − 8 is filled by a draw.
- **The readout's batch.** The readout draws its own 32 moments by the same rule, but only from the moving moments in the pool. The encoder and predictor draw from every moment in the pool.
- **When a part steps.** A part takes its Adam step only once its own pool holds a moment: the encoder and predictor from second 11, and the readout from the first moving moment.
- **The random draws** for each start, at each second, come from a generator seeded by the start's seed, the second and the part. So nothing depends on which other starts run in the same batch.
- **SIGReg directions.** The 256 directions are redrawn every second, from a seed fixed by the second, and are shared by every start. Each start's statistic uses only its own batch.

**The learners.**
- **Seeds.** Each start's seed is fixed by its city and episode. A switched start takes the seed of its first city. Each part is drawn from the start's seed and the part's number.
  - So cold and the untrained frozen encoder start from the same encoder.
  - Every learner's readout starts from the same seed.
- **Progress.** The readout learns progress scaled by the running mean and spread of that measure over the moving moments in the pool. Its forecast is turned back into metres for scoring. The four chances are not scaled.
- **Raw learning live** reads the c × 96 numbers. The pace is already one of the 96, so it is not added a second time.
- **Batching.** All 80 unswitched and 80 switched starts run as one batched model, each start with its own weights, Adam state and draws. A test shows that a batched learner equals each start learning alone, for all three kinds of learner. Further tests check:
  - nothing after second t changes a forecast or weight up to t;
  - a run cut into pieces equals an uncut run;
  - the readout moves no encoder weight;
  - on a made-up stream where blocked follows from the frame, the cold learner beats the plain rate.
- **Health** is taken for the untrained frozen encoder as well as for cold.

**The scores.**
- **Errors.** Blocked and close use the Brier score. Progress uses the mean absolute error, as in Track A.
- **The plain rate's forecast** for a moment is the mean of that measure over the moving moments of the same start already in the pool (seconds up to t − 8).
- **"Beats".** A question is won when the 95% interval of opponent minus cold lies wholly above zero. Every forecast is kept (start, second, machine, the six forecasts), and every window, curve and interval is computed from those records.
- **Recovery** counts only moments after the switch in its last five minutes.

**Time, from the first timed piece.**

Each cell is milliseconds per watched second, on the Apple GPU, measured over 120 seconds of tuning streams at 22:12.

| Learner | Starts | ms |
|---|---|---|
| cold, context 4, (ii) | 36 | 124 |
| cold, context 4, (ii) | 160 | 203 |
| cold, context 4, (i) | 160 | 267 |
| untrained frozen, context 4 | 160 | 115 |
| raw learning live, context 4 | 160 | 39 |

- **A held-city run** of the cold learner takes 12 to 16 minutes, in four-minute pieces.
- **Stage one in all** is about 40 minutes of held-city runs and 30 minutes of tuning. This is inside the plan's estimate, so the plan is not resized.

**The tuning runs, in order.** Each result is written below before the next run starts.
1. Cold on (i), context 1, rates 3e-4, 1e-3 and 3e-3. Then the same at context 4.
2. Cold on (ii) at the chosen rate and context, μ 0.1 and 0.5.
3. Raw learning live and the untrained frozen readout, each at the three rates, at the chosen context.

## Tuning results

**Choice 1 (22:30): context 1, rate 1e-3.** Brier of blocked at 3 s over minutes 30 to 60, the mean of the 12 tuning streams, cold on objective (i):

| Rate | Context 1 | Context 4 |
|---|---|---|
| 3e-4 | 0.0516 | 0.0482 |
| 1e-3 | **0.0464** | 0.0498 |
| 3e-3 | 0.0526 | 0.0566 |

- **For context, not for choosing:** on the same streams and minutes, constant velocity scores 0.0363 and the plain rate 0.0684.
- The best cold setting is far better than the plain rate, so it learns. But it is worse than constant velocity on the tuning streams, which is a warning for question 1.

**Choice 2 (22:47): μ 0.5.** Cold on objective (ii), context 1, rate 1e-3: μ 0.1 scores 0.0451 and μ 0.5 scores **0.0446**. Both beat objective (i) at the same setting (0.0464) on the tuning streams.

**Choice 3 (22:50): raw learning live at rate 1e-3, the untrained frozen readout at 3e-3.** Both at context 1:

| Rate | Raw learning live | Untrained frozen |
|---|---|---|
| 3e-4 | 0.0354 | 0.0562 |
| 1e-3 | **0.0319** | 0.0452 |
| 3e-3 | 0.0329 | **0.0401** |

- **A second warning, before any held-city run:**
  - Raw learning live (0.0319) beats constant velocity (0.0363) on the tuning streams.
  - Cold (0.0446) is behind both, and behind the untrained frozen encoder (0.0401).
  - If the held cities agree, cold fails question 1.
- **The held-city runs follow, in this order:**
  1. cold (ii), context 1, rate 1e-3, μ 0.5;
  2. raw learning live, rate 1e-3;
  3. the untrained frozen encoder, rate 3e-3;
  4. cold (i), rate 1e-3.
  Each runs on the 80 unswitched and 80 switched starts.

## Stage one results (2026-12-16, 23:30)

**Cold fails question 1, so stage two does not start.** It also fails question 4.

**Changes after a run.**
- **A bug fix in the health summary.** It first counted 80 starts against records of 160 and stopped with an index error. That was a code fix only; nothing in the scoring changed.
- **Added after the result, not fixed beforehand:**
  - three diagnostics: the scaling and pool sizes in the first minutes, the linear probe of the final latent, and the count of latents that fell in rank;
  - one extra held-city run: the untrained frozen readout at cold's rate, 1e-3;
  - one extra interval: raw learning live against constant velocity.
  All are marked below. The diagnostic scripts live in the scratch folder, not in the repository.

**The questions.** Blocked at 3 s, Brier over minutes 50 to 60 (seconds 3,000 to 3,591), on the 80 unswitched starts. Each difference is opponent minus cold, so positive means cold is better. The intervals are 95% stratified bootstraps over starts within cities, with 10,000 draws, pooled as the mean of the four city means.

| Question | Opponent | Difference | 95% interval | Verdict |
|---|---|---|---|---|
| 1 | constant velocity | −0.0116 | [−0.0146, −0.0088] | cold worse |
| 1 | untrained frozen encoder (its readout at 3e-3, cold's at 1e-3) | −0.0102 | [−0.0129, −0.0078] | cold worse |
| 4 | raw learning live | −0.0203 | [−0.0229, −0.0179] | cold worse |

- **The two readouts in question 1 learn at different rates,** each chosen on the tuning streams: 3e-3 for the untrained encoder, 1e-3 for cold. **Added after the run:** the untrained frozen readout at 1e-3 on the same held streams scores 0.0512, and cold is still worse: −0.0058 [−0.0087, −0.0031].
- **Added after the run:** raw learning live against constant velocity at 60 minutes: +0.0087 [+0.0072, +0.0103]. So raw is better, and the harness can register a win.

**Pooled Brier at 60 minutes:**

| Learner | Brier |
|---|---|
| raw learning live | 0.0367 |
| constant velocity | 0.0454 |
| untrained frozen | 0.0468 |
| cold (ii) | 0.0570 |
| cold (i) | 0.0599 |
| plain rate | 0.1104 |

**Secondary results (99.4%).**
- **(ii) against (i), for cold:** +0.0029 [−0.0010, +0.0064], level.
- **The other measures, at 60 minutes.**
  - Cold is worse than raw learning live and the untrained frozen encoder on blocked at 5 s. It is level with constant velocity there.
  - Cold is worse than all three on progress at 3 and 5 s, by 0.30 to 0.55 m.
  - On close at 3 and 5 s, cold beats constant velocity (whose close forecast is only 0 or 1), is level with the untrained frozen encoder, and is slightly worse than raw.
- **Every ten-minute window:** cold is worse than all three opponents.

**The main figure: cold's learning curve.** Brier of blocked at 3 s in each five-minute window, pooled over the four cities and 20 starts:

| Minutes | 0–5 | 5–10 | 10–15 | 15–20 | 20–25 | 25–30 | 30–35 | 35–40 | 40–45 | 45–50 | 50–55 | 55–60 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| cold (ii) | 0.187 | 0.103 | 0.074 | 0.066 | 0.056 | 0.070 | 0.065 | 0.061 | 0.057 | 0.055 | 0.057 | 0.055 |
| raw learning live | 0.146 | 0.072 | 0.052 | 0.042 | 0.039 | 0.045 | 0.042 | 0.041 | 0.038 | 0.035 | 0.038 | 0.035 |
| untrained frozen | 0.170 | 0.084 | 0.060 | 0.055 | 0.047 | 0.057 | 0.053 | 0.051 | 0.046 | 0.046 | 0.048 | 0.045 |
| constant velocity | 0.073 | 0.052 | 0.042 | 0.041 | 0.041 | 0.046 | 0.048 | 0.049 | 0.042 | 0.043 | 0.045 | 0.045 |
| plain rate | — | 0.130 | 0.099 | 0.094 | 0.089 | 0.108 | 0.111 | 0.116 | 0.104 | 0.109 | 0.109 | 0.110 |

- **Cold is never better than constant velocity in any window,** so there is no window from which it stays better.
- **Raw learning live is better than constant velocity from minute 20 on,** and stays better in every later window.
- The plain rate has no forecast in the first window for most starts, because the pool is still empty.

**The world changes half way (switched streams).**
- **At 60 minutes,** cold is again worse than all three:
  - constant velocity: −0.0177 [−0.0223, −0.0139];
  - the untrained frozen encoder: −0.0111 [−0.0133, −0.0089];
  - raw learning live: −0.0233 [−0.0263, −0.0207].
- **Recovery,** in median minutes after the switch with its 95% interval, and the share not back within 30 minutes:

| Learner | Median minutes | 95% interval | Not back |
|---|---|---|---|
| cold (ii) | 2 | 1 to 4.5 | 1% |
| cold (i) | 3 | 1 to 6 | 4% |
| raw learning live | 3 | 2 to 6 | 1% |
| untrained frozen | 2.5 | 1 to 5 | 3% |
| constant velocity | 1 | 1 to 2 | 3% |

- **Before the switch** (minutes 25 to 30 in city A), the Brier is: cold 0.070, raw 0.045, untrained frozen 0.057, constant velocity 0.047.
- **Every learner recovers within a few minutes,** measured against its own level in city B. Cold's trouble is its level, not the switch.

## Why cold fails

**1. Health: not a collapse, but a narrow latent.**
- **The collapse rule fired at minute 1 for every start.** At minute 1 the rank is low from the start, not falling: it is 4.2 (median), over a pool of about 200 mostly idle moments.
  - The median reaches 16 at minute 5, and is 22.7 at 10, 34.6 at 30 and 38.8 at 60.
  - The spread stays near 0.9 throughout.
- **Diagnostic after the run:** 9 of the 80 starts fell below 16 again after first reaching it. For the untrained frozen encoder, 2 did.
- **The untrained encoder's latents are wider:** rank 64 at minute 60. An hour of watching leaves the latent narrower than random weights, and SIGReg does not spread it to full rank in that time.

**2. What the latent holds, by a linear probe (diagnostic after the run).**
- **The probe.** For each start, a linear head reads blocked at 3 s from:
  - cold's final latent;
  - the untrained encoder's latent;
  - the raw scaled frame.
  It is fitted on that start's own moving moments in minutes 0 to 50 and scored on minutes 50 to 60.
- **The result:** cold 0.0594, untrained 0.0596, raw 0.0425.
- **What it means.** By a linear probe, after an hour of watching, the latent holds no more about blocked than random weights do, and much less than the raw numbers. Most of the loss is in the latent itself, not only in how the readout learns on it. A nonlinear head might read more from either latent; that was not tested.

**3. Scaling in the first minutes (diagnostic after the run).**
- **The running spreads move a lot early on.** Compared with their values at minute 60, they differ by a median 87% at minute 1, 49% at minute 5, 34% at minute 10 and 10% at minute 30.
- **Every shift moves every input,** so cold's prediction targets and its readout's inputs keep moving through the first half hour.
- **Scaling alone does not explain the gap.** Raw learning live uses the same scaling and still wins. But scaling slows a learner that must also learn its encoder.

**4. The rate.**
- **The plan gives cold one rate,** shared by its encoder and its readout.
- **On the tuning streams, at the same readout rate (1e-3),** cold (0.0446) and the untrained frozen readout (0.0452) were level. The frozen readout then gained at 3e-3 (0.0401).
- **On the held streams (added after the run),** the frozen readout at 1e-3 scores 0.0512, against 0.0468 at 3e-3. So the rate explains part of the gap to the untrained encoder, but cold is still worse at the same rate.
- **A readout rate of its own** for cold might narrow the gap to the untrained encoder. The probe says it would not close the gap to raw.

**5. Thin early replay (diagnostic after the run).**
- **The pool of moving moments starts very small.** Its median size is 1.5 at minute 1, 70 at minute 2 and 403 at minute 5. Some starts have no moving moment at all until after minute 10.
- **This is what makes the first window so bad:** 0.187 against 0.073 for constant velocity.
- **It does not explain the gap at 60 minutes.** By minutes 50 to 60 the pool holds a median of 12,500 moving moments.

**What this means.**
- **Nothing here suggests that a head start would help, but it is untested.** After an hour, by a linear probe, the cold learner's latent holds no more about blocked than an untrained encoder, and much less than the 96 numbers it reads. Warm training would use the same objective. Whether stage two runs anyway is the coordinator's decision.
- **What would need repair,** for the coordinator to choose:
  1. An objective that keeps the sensed facts in the latent. Objective (ii) at μ 0.5 helped little (+0.003, level).
  2. A readout rate of its own for cold.
- **The live readout on the raw numbers is the strongest learner here.** It beats constant velocity from minute 20 and stays better to the end.

## Finding the cause, on the tuning streams only (fixed 2026-12-16, 23:45, before these runs)

The four held cities are used up for this question. Every run below uses the 12 tuning streams, at context 1, with the stage-one rule.
- **Score:** Brier of blocked at 3 s over minutes 30 to 60.
- **Intervals:** paired by stream, as a 95% bootstrap over the 12 streams (10,000 draws). With 12 streams they are wide.

**Check 1: the ceiling.**
- **Labels only.** The same encoder (width 256, latent 128) and readout, but the readout's gradient goes into the encoder and there is no watching loss. Rates 3e-4, 1e-3 and 3e-3.
- **Labels and watching.** Both gradients go into the encoder: the readout's, and objective (ii) with μ 0.5. The same three rates.
- **The comparisons:**
  - labels only against raw learning live, each at its best rate (raw: 1e-3, 0.0319);
  - labels and watching against labels only, each at its best rate. The difference is what watching is worth.
  The rates are chosen on the same streams that score them, a small selection effect with three rates. All rates are reported.
- **The reading.** With context 1 the encoder sees exactly raw's 96 numbers. If labels only does not beat raw, no loss that only watches will, and question 4 cannot be passed in this set-up.

**Check 2: what the path drops.**
- **What is read back.** Each of the 96 scaled sensed numbers is read back, by a ridge with folds over time, from three latents:
  - the untrained encoder;
  - cold after an hour (the tuning run at μ 0.5, rate 1e-3);
  - the labels-only encoder after an hour.
- **How.** Each ridge is fitted on a stream's moments in minutes 0 to 50, with R² taken on minutes 50 to 60, as the mean over streams. Blocked at 3 s is read the same way, as a Brier.
- **What is reported:** the four numbers blocked depends on (free space ahead, people near, the nearest body's distance ahead and side offset), and every number that the untrained path or learning drops by more than 0.1.

**Check 3: SIGReg's sample.**
- **Two variants of cold,** at μ 0.5, rate 1e-3:
  - SIGReg computed on 256 pool moments drawn for it each second, instead of on the batch of 32;
  - a latent of 32 instead of 128.
- **Against cold as tuned:** the rank at minute 60, the linear probe of blocked on the final latent, and the live Brier.

## The cause checks: results (2026-12-17, 00:15)

**Change after the first run.** The read-back was fixed as: fit on minutes 0 to 50, R² on minutes 50 to 60. In those ten minutes some numbers barely vary, so R² falls to values such as −479 for the goal distance left, and it says nothing about the latent. The read-back and the probe of blocked were therefore redone with five contiguous time blocks over the whole hour: each block is predicted from the other four. The probe as fixed is reported beside it.

**Check 1: the ceiling.** Brier of blocked at 3 s over minutes 30 to 60, the mean of the 12 tuning streams:

| Rate | Labels only | Labels and watching | Raw learning live | Cold (watching only) |
|---|---|---|---|---|
| 3e-4 | **0.0336** | 0.0370 | 0.0354 | — |
| 1e-3 | 0.0351 | **0.0369** | **0.0319** | **0.0446** (μ 0.5) |
| 3e-3 | 0.0360 | 0.0396 | 0.0329 | — |

Each at its best rate, paired by stream, 95% intervals. Each difference is opponent minus candidate, so positive means the candidate is better.
- **Labels only against raw:** −0.0017 [−0.0036, −0.0001]. Labels only is worse.
- **Labels and watching against labels only:** −0.0033 [−0.0050, −0.0016]. Adding watching costs, here.
- **Labels and watching against raw:** −0.0050 [−0.0069, −0.0030].
- **Labels only against cold:** +0.0109 [+0.0073, +0.0147].
- **What this means.** With context 1 the encoder sees exactly raw's 96 numbers. Even trained on the labels themselves, an encoder learning live for an hour does not beat raw learning live on them. So no loss that only watches will, and question 4 cannot be passed in this set-up. Watching added beside the labels makes it worse, not better.

**Check 2: what the path drops.** R² of each scaled sensed number read back linearly from the latent, the mean over the 12 streams. The differences are 95% intervals over the streams.

| Number | Untrained | Cold after an hour | Labels only after an hour | Cold minus untrained | Labels minus untrained |
|---|---|---|---|---|---|
| own speed | 0.69 | 0.47 | 0.93 | −0.23 [−0.32, −0.13] | +0.23 [+0.18, +0.29] |
| own pace | 0.55 | 0.11 | 0.86 | −0.44 [−0.56, −0.32] | +0.31 [+0.25, +0.38] |
| free space ahead | 0.40 | 0.37 | 0.32 | −0.03 [−0.32, +0.27] | −0.08 [−0.16, −0.01] |
| people near | 0.78 | 0.85 | 0.78 | +0.07 [+0.03, +0.13] | −0.01 [−0.06, +0.06] |
| nearest body, distance ahead | 0.48 | 0.35 | 0.69 | −0.12 [−0.23, −0.02] | +0.21 [+0.15, +0.27] |
| nearest body, side offset | 0.45 | 0.43 | 0.58 | −0.02 [−0.17, +0.16] | +0.13 [+0.00, +0.28] |

- **The untrained path keeps every number only partly.** Of the 96, 93 read back below 0.9, with a median of 0.47. Free space ahead (0.40) and the nearest body's position (0.45 to 0.48) are among the weakest already at the start.
- **What watching drops.** Over the hour, cold drops 55 numbers by more than 0.1. Most of all, it drops the two that define blocked: own pace (0.55 to 0.11) and own speed (0.69 to 0.47).
  - The predictor is handed the pace as its action, so the latent has no reason to keep it.
  - Watching also drops accelerations, turns, the bodies' velocities and the far body slots (n3 to n7). It gains slow, predictable numbers: the crossing's distance (0.65 to 0.86), the stage (0.45 to 0.71) and the goal ahead (0.58 to 0.76).
- **What the labels keep.** The labels-only encoder raises speed, pace and the nearest body's position, and drops the far bodies.
- **The probe of blocked,** across the five time blocks:
  - untrained 0.0509, cold 0.0479, raw 0.0383.
  - Untrained minus cold: +0.0030 [−0.0002, +0.0068]. Raw minus cold: −0.0096 [−0.0152, −0.0046].
  - The labels-only encoder scores 0.0254, but it was trained on these same labels across the whole hour, so its probe is optimistic.
  - As fixed (fit 0 to 50, score 50 to 60): untrained 0.0696, cold 0.0628, labels 0.0356, raw 0.0494.

**Check 3: SIGReg's sample.**

| Variant | Rank at minute 60 (median) | Live Brier, minutes 30 to 60 | Against cold, live | Probe of blocked |
|---|---|---|---|---|
| cold as tuned (SIGReg on 32, latent 128) | 35.5 | 0.0446 | — | 0.0479 |
| SIGReg on 256 moments | 60.7 | 0.0443 | +0.0003 [−0.0011, +0.0016] | 0.0513 |
| latent 32 | 21.6 of 32 | 0.0455 | −0.0010 [−0.0029, +0.0010] | 0.0521 |

- **A larger sample brings the rank back** (35 to 61). It also brings back the nearest body's distance ahead (+0.14 [+0.04, +0.22] over untrained). But the live Brier is level, and the probe is worse than cold's: −0.0034 [−0.0061, −0.0010].
- **A narrower latent uses more of its width,** but keeps less (median R² 0.19). Its live Brier is level and its probe worse: −0.0042 [−0.0063, −0.0020].
- **The narrow rank is not what costs blocked.** What costs it is that watching does not keep own speed and pace.

**Reading.**
- **Blocked within 3 s is a question about the present frame.** Its definition is own speed under 0.2 m/s while pace asks to move. A learner reading the 96 numbers directly gets there fastest.
- **Watching, as set up here,** keeps what is predictable over 8 seconds and drops what the predictor is handed (the pace) or what changes fast (own speed, accelerations, the bodies' velocities).
- **Even the labels cannot make a latent beat raw** in an hour from nothing. So this question cannot show what a world model is worth.

## Where a latent could know more than this second's 96 numbers

- **A longer past.** The frame says that a crossing is closed, not for how long. The light's timing is hidden (`crossing_change` is never read), but its past shows in the stream.
  - In episode 3 of six tuning cities there are 2,105 moments with a closed crossing within 30 m. The share that opens within 5 s is 0.42 when it has been closed for under 5 s, 0.11 at 5 to 15 s, and 0.65 at 15 to 30 s.
  - This is a rough count: "closed so far" restarts whenever the crossing's distance jumps.
  - **Corrected on 2026-12-17: this count was wrong in two ways.** The corrected numbers are in "Step 1" below.
    - It left out the waits at the line (distance 0).
    - Its label missed openings that came between two recorded seconds when the machine drove straight through. In those cases the next row already shows the next crossing.
  - The same goes for how long a body ahead has stood still, and for the machine's own recent stops.
  - For blocked within 3 s the past adds little: context 4 did not help cold in tuning, and raw learning live on one second already beats constant velocity.
- **The other machines.** One learner serves four machines, but each frame holds only what its own machine senses. What another machine saw further along a shared route is in no frame. A latent could only know it by reading the other machines' frames at the same second.
- **Places seen before.** The frame has no absolute position (the heading and time are dropped, and the goal and path are relative). So nothing can tie a memory to a place, such as a crossing that blocks often, unless a position or place key is added to the input.

## Proposal

**Change the question, openly and on the record, to one where the past holds part of the answer and this second does not.**
- **The new question:** whether the crossing ahead opens within 5 s, for moments with a closed crossing within 30 m. It is scored by the Brier score, and blocked within 8 s is the secondary.
  - Both are known from the stream 5 or 8 s later, and nothing hidden is read.
- **The order:**
  1. **On the tuning streams first, a check that the past helps at all.** Raw learning live with context 1, 4 and 32 on the new question. If 32 seconds do not beat one, the question is not fair either, and it stops there.
  2. **Then the learner, fixed on the tuning streams.**
     - Its latent is carried from second to second, so that it can hold the past.
     - It is trained by watching, with the readout's gradient stopped.
     - Its opponents: raw learning live with the same 32 seconds as numbers (so it cannot know less than the latent), raw learning live with context 4, the plain rate, and the rate given how long the crossing has been closed, as context only.
     - It earns its place only by beating raw learning live with 32 seconds. That is the fair test: a compressed memory learned live against the same past fed in whole.
  3. **Then one run on cities never scored in any live run:** Mumbai, Paris, São Paulo and Tokyo, episodes 1 to 20.
     - They are not tuning cities and not the held four. The 29-city encoder training saw them, which matters only for a warm learner, not for one starting cold.
- **Disk.**
  - 80 new stream files take about 0.55 GB (6.8 MB each).
  - Four learners on 80 starts take about 1.5 GB. Starts with a switch would double the runs.
  - With 15 GB free, nothing has to go.
  - If space is needed, the candidates are, for the coordinator to decide:
    - `data/latent-01/train-frames.npy` (2.3 GB, needed only for warm pretraining, now parked);
    - the held runs' `state.pt` files (about 1.3 GB; the forecasts are kept);
    - the tuning and cause runs' `state.pt` files (about 0.5 GB).
  - Nothing was deleted.

## Step 1: does the past help? (fixed 2026-12-17, 00:30, before the runs)

The coordinator accepted that question 4 cannot be passed on blocked within 3 s with one second of context. That result stays above as a failure.
- Step 1 asks whether 32 seconds of the past beat one second, on two events, with raw learning live, on tuning streams only.
- If 32 seconds do not beat one by an interval above zero, this line stops.

### The two events, from the stream alone

- **Blocked within 8 s.** The simulator's `stop_8`: a forced stop (speed under 0.2 m/s while pace asks to move) in the next 8 seconds. It is asked at every moving moment.
- **The crossing ahead opens within 5 s.**
  - **When it is asked:** when the crossing ahead is closed and within 30 m.
  - **Answer 1:** within the next five recorded seconds the crossing is seen open, or it is left behind. Left behind means the distance to the crossing ahead was under 2 m and then rose by more than 2 m, so the machine crossed. Only an open crossing can be crossed.
  - **Not asked:** if the crossing ahead changes while the machine is 2 m or more from it (a new route), the question about the old crossing has no answer.
  - **Answer 0:** otherwise.
  - **A check, not an input.** On signalised crossings, the label agrees with the simulator's hidden time to the next change (`crossing_change` ≤ 5) at every one of the 14,728 signalised moments counted below (all 24 streams, minutes 30 to 60).
    - The hidden field is used for this check only. It is not a label and not an input.
    - Five moments, all in berlin, were left not asked because the crossing ahead changed away from the line.
- **What the frame shows.** It shows the crossing's distance, whether it is signalised, and whether it is open now. It does not show for how long the crossing has been closed.
  - On these streams, the share that opens within 5 s by seconds closed so far is:

    | Closed so far | Share opening within 5 s | Moments |
    |---|---|---|
    | under 5 s | 0.25 | 4,070 |
    | 5 to 10 s | 0.055 | 3,409 |
    | 10 to 15 s | 0.054 | 3,501 |
    | 15 to 20 s | 0.63 | 3,625 |
    | 20 to 25 s | 0.996 | 1,455 |

  - The closed phase of a signalised crossing lasts about 22 s. So the past of the stream holds most of the answer, and one second holds little of it.

### Streams

- **The 12 tuning streams** (episode 3 of amsterdam, bangkok, barcelona, beijing, berlin, cairo, chicago-downtown, hong-kong, las-vegas, los-angeles, miami, moscow).
- **Twelve more streams:** episode 3 of munich, new-york, rome, san-diego, san-francisco, san-jose, seattle, shanghai, singapore, toronto, vancouver and washington.
  - Twelve streams gave wide intervals last time, and the crossing event is concentrated in a few of them.
  - Seoul is left out: its episode 3 has no moving moment in minutes 30 to 60.
  - Mumbai, Paris, São Paulo and Tokyo are kept for the final run, and the four held cities are used up.
- **Counts per stream in minutes 30 to 60.** A wait is a run of consecutive asked seconds of one machine. Blocked moments are moving moments.

  | Stream | Crossing waits | Crossing moments | Opens within 5 s | Blocked moments | Blocked within 8 s |
  |---|---|---|---|---|---|
  | amsterdam | 15 | 222 | 0.32 | 5,948 | 0.087 |
  | bangkok | 28 | 365 | 0.32 | 5,769 | 0.097 |
  | barcelona | 33 | 111 | 0.97 | 6,242 | 0.082 |
  | beijing | 4 | 10 | 1.00 | 2,164 | 0.041 |
  | berlin | 85 | 932 | 0.35 | 6,610 | 0.151 |
  | cairo | 0 | 0 | | 354 | 0.088 |
  | chicago-downtown | 79 | 1,428 | 0.28 | 6,427 | 0.195 |
  | hong-kong | 27 | 370 | 0.31 | 4,029 | 0.175 |
  | las-vegas | 43 | 431 | 0.41 | 4,645 | 0.151 |
  | los-angeles | 47 | 332 | 0.52 | 6,625 | 0.095 |
  | miami | 64 | 921 | 0.30 | 6,972 | 0.191 |
  | moscow | 7 | 36 | 0.86 | 5,888 | 0.043 |
  | munich | 8 | 97 | 0.36 | 6,573 | 0.147 |
  | new-york | 83 | 1,456 | 0.30 | 6,913 | 0.210 |
  | rome | 26 | 291 | 0.34 | 6,152 | 0.101 |
  | san-diego | 98 | 1,704 | 0.28 | 6,633 | 0.275 |
  | san-francisco | 80 | 1,313 | 0.28 | 6,933 | 0.219 |
  | san-jose | 48 | 535 | 0.37 | 6,635 | 0.132 |
  | seattle | 88 | 1,179 | 0.32 | 6,167 | 0.211 |
  | shanghai | 51 | 226 | 0.62 | 6,047 | 0.132 |
  | singapore | 4 | 28 | 0.39 | 1,551 | 0.141 |
  | toronto | 76 | 1,371 | 0.26 | 6,660 | 0.246 |
  | vancouver | 106 | 1,598 | 0.30 | 6,860 | 0.261 |
  | washington | 72 | 1,110 | 0.30 | 6,678 | 0.228 |

- **Which streams count.**
  - The unit is the stream. Seconds within one wait are near copies of each other, so they are not independent.
  - **The crossing event** counts only streams with at least 10 waits in minutes 30 to 60. That leaves 19 streams, 9 of them tuning streams. The limit was chosen on these counts only.
  - **Blocked within 8 s** counts all 24 streams.

### The runs

- **Learner.** Raw learning live as before: one hidden layer of 64, per-start AdamW, batches of 32 (the four newest moments, then draws from the pool).
- **One learner per event.** Each readout draws only from its own event's asked moments, so the 6,000 blocked moments in a stream do not swamp a few hundred crossing moments.
- **Context.** 1, 4 and 32 seconds of the 96 numbers.
  - All three learn from, and are scored on, the same moments: second 31 onward, so that 32 seconds are always behind.
  - The same seeds give the same draws, so only the window differs.
- **Rates.** 3e-4, 1e-3 and 3e-3 for every context.
  - All nine cells are reported.
  - The main line takes each context at its best rate by mean Brier in minutes 30 to 60. The matched-rate comparisons are reported beside it.
- **Score.**
  - The Brier score in minutes 30 to 60 (seconds 1800 to 3591), as each stream's mean over its asked moments.
  - The interval is a 95% bootstrap over streams, with 10,000 draws.
  - The two events are reported separately. The plain rate (each stream's running share so far) is shown beside them.
- **Rule.** For each event, step 1 holds if 32 seconds beat one second with the 95% interval above zero.
  - Step 2 runs only on an event where step 1 holds.
  - If it holds for neither event, this line stops here.

### What I expect, written before the runs

- **A ceiling, not a forecast.** It is a lookup of the share that opens, fitted on the other cities and tested on each city in turn.
  - **One second:** keyed by signalised or not and by distance band (under 2 m, 2 to 10 m, 10 to 30 m). Mean Brier 0.180.
  - **32 seconds:** the same keys plus seconds closed so far, up to 31. Mean Brier 0.042.
  - **Gain of 32 seconds over one:** +0.138 [+0.117, +0.156] on the 19 streams, and +0.126 [+0.089, +0.155] on the 9 tuning streams among them.
  - **Gain of four seconds over one:** only +0.006.
- **The live learner.**
  - It starts from nothing, with 3,072 inputs at 32 seconds. It must find the 22-second timing in about 100 to 200 waits of its own stream, mixed with crossings that are not signalised.
  - I expect it to take a part of the ceiling, about +0.02 to +0.06. The interval should be about ±0.015 on 19 streams.
  - If it fails, that reads as "could not learn the timing in an hour from nothing", not as "the past holds nothing".
- **Blocked within 8 s.**
  - A ceiling keyed on stopped now, stopped seconds in the last 4, and stopped seconds in the last 32 gives:
    - 32 seconds over one: +0.002 [+0.001, +0.003];
    - 32 seconds over four: +0.0005 [−0.0003, +0.0012].
  - So I expect level, with an interval spanning zero. It may come out worse, because 32 times the inputs is slower to learn from.
- **Disk.**
  - Twelve new stream files take about 85 MB, and the event files a few MB.
  - The two context-32 learners take about 0.2 GB each, and the others much less.
  - In all, well under the 3 GB allowed.

## Step 1 results (2026-12-17, 00:40)

Six learners of 72 starts each (24 streams × 3 rates) ran the whole hour on the Apple GPU. Each took 50 to 240 seconds.

### The crossing ahead opens within 5 s (19 streams)

| Context | Rate 3e-4 | Rate 1e-3 | Rate 3e-3 |
|---|---|---|---|
| 1 s | 0.2385 | 0.2791 | 0.3028 |
| 4 s | 0.2621 | 0.2969 | 0.3123 |
| 32 s | **0.1340** | 0.1475 | 0.1687 |
| Plain rate | 0.2138 | | |

Mean Brier in minutes 30 to 60.

- **32 seconds beat one: +0.1045 [+0.0768, +0.1289].** Both are at their best rate, which is 3e-4 for each. Step 1 holds for this event.
- **32 s beats 1 s at every matched rate:** +0.1045 at 3e-4, +0.1316 at 1e-3, +0.1341 at 3e-3.
- **Other comparisons:**
  - 32 s over 4 s: +0.1281 [+0.0960, +0.1560].
  - 4 s over 1 s: −0.0236 [−0.0342, −0.0131].
  - 1 s against the plain rate: −0.0247 [−0.0428, −0.0080]. One second learned live is worse than the plain rate.
- **By stream,** 32 s is better in 18 of the 19.
  - barcelona is worse by 0.046 (97% of its moments open within 5 s).
  - rome and las-vegas gain only about 0.01.
- **Against what I expected:** I expected +0.02 to +0.06. The gain is +0.10, close to the lookup ceiling of +0.138.
  - At its best rate, raw learning live with 32 seconds reaches a Brier of 0.134. The lookup ceiling reaches 0.042, so there is room left for a better learner.

### Blocked within 8 s (24 streams)

| Context | Rate 3e-4 | Rate 1e-3 | Rate 3e-3 |
|---|---|---|---|
| 1 s | **0.0718** | 0.0743 | 0.0806 |
| 4 s | 0.0739 | 0.0795 | 0.0880 |
| 32 s | 0.0945 | 0.1036 | 0.1175 |
| Plain rate | 0.1279 | | |

- **32 seconds lose to one: −0.0226 [−0.0271, −0.0184].** They lose in every one of the 24 streams. Step 1 does not hold for this event.
- 4 s also loses to 1 s, by −0.0021 [−0.0035, −0.0007].
- The ceiling said the past holds at most +0.002 here. Raw learning pays for 32 times the inputs and gets almost nothing back.

### What this settles, and what it leaves open

- **Step 2 runs on the crossing event only.** Blocked within 8 s stays as a reported failure of the longer past.
- **Every context did best at the lowest rate on the grid,** in both events. So the grid's lower edge may be cutting the results short.
  - For step 2 the grid gains 1e-4 below it, for every learner: 1e-4, 3e-4, 1e-3 and 3e-3.
  - The raw opponents with 1 s and 32 s get the extra rate too, so they are chosen on the same grid.

## Step 2: a carried memory beside this second's numbers (fixed 2026-12-17, 00:50, before the runs)

On the crossing event only, on its 19 streams. The rates are 1e-4, 3e-4, 1e-3 and 3e-3 for every learner.

### The memory

- **The cell.** A gated recurrent cell (GRU form) with a memory of 64 numbers.
  - Each second it reads that second's 96 numbers, the pace among them like any other number, and its own memory from the second before.
  - It starts at zero at second 0 and is carried through the whole hour, one memory per machine.
- **The readout** reads this second's 96 numbers directly, plus the memory, through one hidden layer of 64.
- **Watching.**
  - A predictor reads the same 96 numbers and memory, and predicts the 96 numbers 1, 2, 3, 5 and 8 seconds ahead (squared error).
  - The memory learns only from that, from nothing, and the readout's gradient is stopped at the memory.
  - **This departs from the JEPA form used so far.** The target is the raw numbers to come, not a latent, so it needs no SIGReg and cannot collapse.
    - Predicting a latent lost the pace and speed in the cause checks.
    - Here the predictor is handed this second's numbers, so the memory only pays where the past says more than the present.
- **Training through time.**
  - A batch moment at second t is replayed from the memory stored at t − 32, through 32 seconds with the current weights. That is 32 seconds of backpropagation through time, the same past that the raw opponent sees.
  - One rate is shared by the cell, the predictor and the readout. The pool and timing rule are unchanged.
  - **Caveat:** the readout trains on a memory replayed from a stored state that older weights made. It forecasts from the carried state.

### Opponents and comparisons

- **The opponents:**
  - the numbers alone (raw with 1 s, from step 1);
  - the numbers with the same memory untrained (fixed at its starting weights);
  - the numbers with 32 seconds given directly (raw with 32 s, from step 1);
  - the plain rate.
- **Beside it, not as the candidate:** the same learner with the readout's gradient let into the memory.
- **Reported:** the candidate minus each opponent on the 19 streams, at each one's best rate and at matched rates, as a 95% bootstrap over streams.
  - The numbers alone is worse than the plain rate, so beating it says little. The opponents that tell are 32 s given directly and the untrained memory.
- **If 1e-4 is again best for every learner,** I report that the grid's edge still binds. I do not move the grid again before the coordinator fixes the marks.

## Step 2: first look (2026-12-17, 01:25)

Three memory learners of 76 starts each (19 streams × 4 rates), plus raw with 1 s and with 32 s at the added rate of 1e-4. Each memory learner took 2 to 6 minutes on the Apple GPU.

### Mean Brier in minutes 30 to 60 (19 streams)

| Learner | 1e-4 | 3e-4 | 1e-3 | 3e-3 |
|---|---|---|---|---|
| Memory by watching (the candidate) | **0.2158** | 0.2342 | 0.2642 | 0.3030 |
| The same, readout's gradient let in | 0.2147 | **0.2056** | 0.2129 | 0.2630 |
| The numbers alone (1 s) | **0.2159** | 0.2385 | 0.2791 | 0.3028 |
| The same memory, untrained | **0.2158** | 0.2400 | 0.2796 | 0.2969 |
| 32 s of numbers given directly | **0.1272** | 0.1340 | 0.1475 | 0.1687 |
| Plain rate | 0.2138 | | | |

### The candidate minus each opponent (positive means the candidate is better)

| Opponent | At each one's best rate | At 3e-4 | At 1e-3 | At 3e-3 |
|---|---|---|---|---|
| The numbers alone | +0.0001 [−0.0040, +0.0045] | +0.0043 [−0.0056, +0.0149] | +0.0149 [−0.0005, +0.0310] | −0.0002 [−0.0168, +0.0149] |
| The untrained memory | +0.0000 [−0.0024, +0.0023] | +0.0058 [−0.0015, +0.0133] | +0.0154 [+0.0014, +0.0288] | −0.0061 [−0.0267, +0.0117] |
| 32 s given directly | −0.0885 [−0.1143, −0.0595] | −0.1001 [−0.1241, −0.0729] | −0.1166 [−0.1409, −0.0901] | −0.1343 [−0.1628, −0.1036] |
| The plain rate | −0.0020 [−0.0166, +0.0125] | | | |

### Beside it: the readout's gradient let into the memory

Its best rate is 3e-4.
- **Against the untrained memory:**
  - +0.0102 [−0.0244, +0.0434] at each one's best rate;
  - above zero at matched 3e-4, 1e-3 and 3e-3, for example +0.0667 [+0.0390, +0.0938] at 1e-3.
- **Against 32 s given directly:** −0.0784 [−0.1007, −0.0550].
- **The candidate minus this variant,** at each one's best rate: −0.0102 [−0.0430, +0.0242].

### Reading the memory back

- **The check:** a ridge fit from the memory to "seconds closed so far" (up to 31), fitted on minutes 30 to 45 and tested on minutes 45 to 60, stream by stream.
- **Median R² at the best rates:**
  - the candidate, −0.19;
  - the untrained memory, −0.14;
  - with the gradient let in, +0.37.
- **At 1e-3:** −0.64, −0.14 and −0.02.
  - The untrained figure is the same at both rates, as it must be: its weights never move.
- **A rough check.** A memory that keeps learning drifts between the two halves, and some streams have few waits.

### What the first look says

- **The memory trained by watching has not learned the crossing's timing in an hour.**
  - At its best rate it is level with the same memory untrained, and with the numbers alone.
  - It is far behind 32 seconds given directly: −0.0885 [−0.1143, −0.0595].
  - Only at 1e-3 does watching pull ahead of the untrained memory (+0.015), and every learner is worse at that rate.
- **Letting the readout's gradient in helps more, but only at matched rates.** At each one's best rate it spans zero against the untrained memory and against the candidate. It is still far behind 32 seconds given directly.
- **The best-rate comparison is close to empty.**
  - At 1e-4 the candidate, the untrained memory and the numbers alone sit at 0.2158, 0.2158 and 0.2159, beside a plain rate of 0.2138. They have learned almost nothing.
  - The best-rate rule picks "learn least" for a learner whose inputs do not help it.
- **The untrained memory is not an independent opponent.** It matches the numbers alone at every rate. Its gates start near one half, so it likely forgets within seconds.
- **Step 1 on the four-rate grid.**
  - Raw with 32 s and raw with 1 s both do best at 1e-4 (0.1272 against 0.2159). So 32 s leads by about +0.089 rather than +0.1045.
  - That margin has no interval yet, but it still holds clearly.
- **Every learner but one did best at the grid's new lower edge, 1e-4.** The exception is the gradient-let-in variant, at 3e-4. As fixed before the runs, the grid is not moved again.
- **Possible causes, none tested yet:**
  - **One shared rate for the cell and the readout.** At 1e-4 the memory is barely trained either. Matched 1e-3 is the only place watching shows (+0.0154 [+0.0014, +0.0288] against the untrained memory), and there the readout learns worse.
    - Separate rates would be a design change, for the coordinator to decide.
  - **The open state is one number of 96, at five horizons.** Its squared error is small beside the rest, so watching may spend the memory on other numbers.
  - **The replay starts from stored states** that older weights made.
- **The marks are the coordinator's.** On this first look, the candidate does not beat 32 seconds given directly, nor the untrained memory at its best rate.

## After the first look: two checks, then the repair (fixed 2026-12-17, 01:45, before these runs)

The coordinator ruled that the step 2 table decides nothing. At the chosen rate, three of its learners had learned nothing. No marks come from it.

### The marks for the final run, fixed now

- **The final run:** Mumbai, Paris, São Paulo and Tokyo, used once, by a candidate that has passed both marks on the tuning streams.
- **"It learned by watching":** better than the plain rate, the numbers alone, and the same memory untrained, each with the 95% interval above zero.
- **"It is worth using":** also not worse than raw learning with 32 s given directly by more than 0.01, with its interval.
  - If raw learning with 32 s wins, the page uses it and the report says so. (Corrected 2026-12-17: the page has no crossing learner. A win makes it this study's working answer, not something on the page.)

### Check 1: an oracle memory

- **Purpose:** to tell a broken readout from a broken memory.
- **The test input.** The readout gets this second's 96 numbers plus one more: the seconds the crossing ahead has been seen closed.
  - It counts consecutive seconds up to and including now, while the same crossing (its distance never rising by more than 2 m) has been seen closed. It is capped at 32, and is 0 when no closed crossing is seen.
  - It is counted from the recorded stream, and it is a test instrument only. It never goes into a learner.
- **The rest is unchanged:** the same raw readout (one hidden layer of 64), the same rates (1e-4, 3e-4, 1e-3, 3e-3), the same 19 streams, moments and scoring.
- **Reading:**
  - near 0.13: the readout is fine and the memory is at fault;
  - near 0.216: no memory can pass in this set-up, and the readout and its rates are repaired first.

### Check 2: is the untrained memory alive?

- **On the step 2 untrained runs:**
  - how much the state changes from second to second;
  - how long it remembers;
  - at what scale it reaches the readout beside the 96 numbers.
- **How long it remembers.** A ridge fit from the memory, fitted on minutes 30 to 45 and tested on 45 to 60, stream by stream, reads back:
  - the seconds closed so far;
  - the 96 numbers of 5, 10 and 20 s ago.
- **The baselines.** Each read-back is shown beside the same fit from this second's numbers alone, and from both. The past numbers are slow, so only the memory's gain over this second counts.
- **The scale:** the size of the readout's first-layer input from the 96 numbers and from the memory, on the asked moments.
- **If the memory is dead or tiny,** this document will say that step 2's comparison with an untrained memory was empty.
- **The equality was not exact at every rate.** The untrained memory against the numbers alone was:

  | Rate | Untrained memory | Numbers alone |
  |---|---|---|
  | 1e-4 | 0.2158 | 0.2159 |
  | 3e-4 | 0.2400 | 0.2385 |
  | 1e-3 | 0.2796 | 0.2791 |
  | 3e-3 | 0.2969 | 0.3028 |

  The check runs regardless.

### Repair (a), only if check 1 says the readout is fine

- **A memory trained by the labels.**
  - It has no predictor. The readout's gradient goes into the memory.
  - The memory has its own rate, separate from the readout's.
- **Rates:**
  - readout: the two best rates of check 1;
  - memory: 1e-4, 3e-4, 1e-3 and 3e-3.
  - That gives eight pairs on each of the 19 streams.
- **Replay from recomputed states, not stored ones.**
  - Each batch moment's memory is rebuilt from zero 64 s back, with the current weights. The gradient runs through the last 32 s.
  - So this learner's first moment is second 63, not 31. The scored moments, minutes 30 to 60, are the same.
- **Forecasts:**
  - the candidate's forecast reads the carried memory;
  - a second forecast from the memory rebuilt the same way is recorded and reported beside it.
- **Its mark here:** come near raw learning with 32 s given directly (0.127 to 0.134). It is reported as the gap at best rates, with its interval.

### Then, not in this report: watching alone

- **The candidate** predicts future latents with SIGReg, the JEPA form approved before these runs.
- **Beside it,** as a named comparison, the run that predicts the raw numbers.

## Check 1 result: the readout is fine; the memory is at fault (2026-12-17, 02:05; the first half is corrected below)

Mean Brier in minutes 30 to 60, on the 19 streams:

| Learner | 1e-4 | 3e-4 | 1e-3 | 3e-3 |
|---|---|---|---|---|
| 96 numbers + seconds seen closed (the oracle) | 0.1455 | **0.1263** | 0.1306 | 0.1462 |
| 96 numbers alone | **0.2159** | 0.2385 | 0.2791 | 0.3028 |
| 32 s of numbers given directly | **0.1272** | 0.1340 | 0.1475 | 0.1687 |
| Plain rate | 0.2138 | | | |

- **Against 32 s given directly** (each at its best rate): +0.0010 [−0.0178, +0.0209], level.
- **Against the numbers alone:** +0.0896 [+0.0734, +0.1049].
- **So one number is enough.** With the seconds closed, the same readout at the same rates reaches 0.126, as good as 32 s of numbers. The readout and its rates are not what fails; the memory has not been giving it that number.
- **The oracle's best rates are 3e-4 and 1e-3.** As fixed above, repair (a) uses these two as its readout rates.
- **Correction after the recount: the readout is not fine.**
  - A live table of the share opened, by signal and seconds closed, scores 0.0435. That is +0.0827 [+0.0647, +0.1014] better than this oracle. See "After the recount" below.
  - Given the exact count, this readout wins 0.088 over the plain rate, about half of the 0.170 the table wins.
  - "One number is enough" holds for the information. It does not hold for this readout's use of it.

## Check 2 result: the untrained memory is alive, small, and short (2026-12-17, 02:05)

On the step 2 untrained runs. The figures are medians over the 19 streams, taken on moving moments in minutes 30 to 60.
- **It is alive.**
  - It changes by 20% of its size from one second to the next.
  - None of its 64 numbers is still; their median spread is 0.27.
  - Its state is the same at every rate (largest gap 0.0), as it must be: the weights are fixed and the seed is the city's.
- **It is small.**
  - Its numbers have a root mean square of 0.29, against 1.09 for the 96 scaled numbers.
  - At the readout's first layer, the memory's input is about a third of the numbers' input. For example, its size is 1.6 against 5.0 at 1e-4, and 2.5 against 7.1 at 3e-4.
  - The readout's weights per input are about the same size on both.
- **It is short.** A ridge read-back (fitted on minutes 30 to 45, tested on 45 to 60, median R² over the targets) gives:

  | Target | From the memory | From this second's numbers | From both |
  |---|---|---|---|
  | This second's numbers | 0.59 | 1 | 1 |
  | The numbers 5 s ago | 0.02 | −0.05 | −0.08 |
  | The numbers 10 s ago | −0.03 | −0.11 | −0.12 |
  | The numbers 20 s ago | −0.07 | −0.12 | −0.22 |
  | Seconds closed so far | −0.12 | −0.85 | −0.56 |

  - The memory holds a blurred copy of the present and almost nothing from 5 s back. How much it keeps at 1 to 3 s was not measured.
  - Its gates start near one half, so it forgets most of each second within a few seconds.
  - **This read-back is coarse.** It fails its own baseline.
  - From this second's numbers, the numbers of 5 s ago come back at −0.05, and "both" is worse than either alone.
  - Over the two halves the streams shift, so fits that cross halves go below zero. Medians over the 96 targets also hide the few slow ones.
  - So read the horizon only as "under 5 s".
- **What that means for step 2.** In effect, step 2's comparison with an untrained memory was empty.
  - The untrained memory was alive, at a third of the numbers' scale, but it kept no past.
  - So the comparison set the candidate against "the numbers alone plus a blurred copy of them". It could not show what watching is worth.

## Repair (a) result: the label-trained memory does not come near (2026-12-17, 02:25)

Two learners of 76 starts each: readout rates 3e-4 and 1e-3, memory rates 1e-4 to 3e-3. The replay is rebuilt from zero 64 s back. Each took about 4 minutes on the Apple GPU.

Mean Brier in minutes 30 to 60, on the 19 streams. Each cell gives the carried forecast, then the forecast from the rebuilt memory.

| Readout rate | Memory 1e-4 | Memory 3e-4 | Memory 1e-3 | Memory 3e-3 |
|---|---|---|---|---|
| 3e-4 | 0.2148 / 0.2164 | 0.1989 / 0.1991 | 0.2101 / 0.2089 | 0.2627 / 0.2720 |
| 1e-3 | 0.2235 / 0.2240 | **0.1971** / 0.1983 | 0.2191 / 0.2212 | 0.2609 / 0.2699 |

- **The best pair is readout 1e-3 with memory 3e-4: 0.1971.**
  - It is the best of eight pairs, against the opponent's best of four rates, and it still loses by 0.070.
  - It has no interval against the plain rate (0.1971 against 0.2138).
  - The two ordered repairs together moved the gradient-let-in memory only from 0.2056 to 0.1971, a gain of 0.008.
  - Against 32 s given directly (best rate 1e-4, 0.1272): −0.0698 [−0.0921, −0.0467].
  - Against the numbers alone (best rate 1e-4): +0.0188 [−0.0138, +0.0506].
- **The rebuilt forecast is no better** (best 0.1983; against 32 s, −0.0711 [−0.0941, −0.0471]). So the gap between the carried and the rebuilt memory is not the cause.
- **The memory holds part of the count, not enough of it.** Read back from the carried memory at memory rate 3e-4, seconds closed so far gives a median R² of:

  | Learner | Median R² |
  |---|---|
  | Readout 1e-3, memory 3e-4 | 0.52 (0.50 by the repo's read-back, see below) |
  | Readout 3e-4, memory 3e-4 | 0.57 |
  | Step 2's shared-rate run with the gradient let in | 0.37 (0.35 by the repo's read-back) |

  The oracle gives the readout the exact count, and reaches 0.126. A blurred count leaves the timing near the opening (15 to 22 s) unresolved.
- **The verdict: repair (a) does not hold.**
  - Trained by the labels themselves, with its own rate and a rebuilt replay, this memory reaches 0.197. That is far from 0.127 to 0.134.
  - As ordered, watching alone (b) is not run.
- **The likely cause, which check 2 measured: the cell forgets too fast to learn the count.**
  - It starts with its gates near one half, as the untrained memory does.
  - On the asked moments, the share of its memory it keeps from one second to the next is:

    | Memory | Kept per second |
    |---|---|
    | Untrained | 0.50 |
    | Best label-trained pair | 0.56 |

  - At 0.56 per second, almost nothing of 15 to 22 s ago is left, and the gradient from there is about as small. That is where the answer lies.
  - **Read back for counts of 10 s or more:** R² 0.10 for the trained memory and −0.65 for the untrained one, over 17 streams.
  - So repair (a) tested this cell at this start, not "a memory trained by the labels" in general.
- **A proposal, not a run.** Start the cell's update gate biased toward keeping, on the scale of the 22 s phase.
  - That is a design change, for the coordinator to rule on.
  - Raw learning gets the count for free: the 32 seconds of the open bit are in its input, and a readout can add them up.
- **Until a memory passes here, raw learning with 32 s given directly is this study's working answer.** It is not on the page: the page has no crossing learner, and what runs there is a regression on MiniMac's hidden state for delivery time and energy.

### Recount of step 1 by the tested path

`src/world/live_tuning.py` holds the event list, the streams left out (seoul, with its reason), the kept-stream rule, the scored moments and the scoring by each start's rate from its setup. It has tests.
- Rescored through it, step 1 gives the same numbers to every digit: 0.1340, 0.2385 and 0.2138, and +0.1045 [+0.0768, +0.1289].
- The rewritten `data/live-02/step-one.json` no longer holds the waits per stream or the per-stream differences behind "18 of 19". The counts table above holds the waits.
- **The oracle count** enters only through the oracle step of `scripts/live_events.py` (`with_oracle`). No learner reads it otherwise.

## Two last tries (fixed 2026-12-17, 02:30, before these runs)

After these two tries the line is decided.
- If a try passes on the tuning streams, it earns the one run on the four cities.
- If neither passes, there are no more variants. A one-page summary is written, with 32 s given directly as the working answer.

**The marks, unchanged:**
- **"It learned by watching":** the 95% interval is above zero against the plain rate, the numbers alone, and the same learner untrained.
- **"It is worth using":** also, against raw learning with 32 s given directly, the interval's lower end is above −0.01.

### Try 1: the cell, started to remember

- **The changed start (chrono, after Tallec and Ollivier).**
  - Each of the 64 memory numbers gets an update-gate bias of −log u, with u drawn uniformly from 1 to 31, per start and seeded.
  - With no input, each number then keeps u/(1+u) of itself per second: time scales from 2 s to 32 s, the same span the opponent is given.
  - The reset gate and all weights start as before.
- **Everything else is as in repair (a):**
  - trained by the labels, with the readout's gradient in the memory;
  - its own memory rate;
  - replay rebuilt from zero 64 s back;
  - the same eight rate pairs: readout 3e-4 or 1e-3, times memory 1e-4, 3e-4, 1e-3 or 3e-3.
- **A real opponent:** the same memory with the same start, untrained (fixed), with readout rates 1e-4 to 3e-3.
- **Its mark here:** within 0.01 of raw learning with 32 s given directly, with its interval (lower end above −0.01).
- **Only if it passes,** watching alone is tried on this memory in the JEPA form: it predicts future memory states, with SIGReg. That is not built yet, and is built only if needed.

### Try 2: the stage one JEPA learner, with 32 s of context

- **The form approved:** an encoder, predicted future latents, SIGReg (weight 0.5, 256 directions), and the readout's gradient stopped at the latent.
  - The pace stays the predictor's action.
  - The decoder (weight 0.5, as in stage one) reads the predicted latents and reproduces the 96 numbers 1, 2, 3, 5 and 8 s ahead.
- **The pace among the numbers it has to predict.**
  - In stage one, the decoder's targets already held the pace. Even so, the latent lost it, because the action hands the predictor the pace.
  - So the decoder here also reads the current latent and reproduces this second's 96 numbers. The latent must then hold the pace itself.
- **Context: 32 s of the 96 numbers,** the same past the raw opponent sees.
- **What I cut, and why.**
  - The encoder and predictor width goes from 256 to 32, and the latent from 128 to 32.
  - **The reason is disk.** Of the 3 GB, `data/live-02` already holds 2.36 GB. At width 256 the encoder's first layer alone, 3,072 × 256 per start over 76 starts, with Adam's two moments, is about 0.8 GB per learner.
  - At width 32, the three learners take about 0.23 GB.
  - Context is kept, and width is cut, as ordered.
- **On the 19 streams, rates 1e-4, 3e-4, 1e-3 and 3e-3 for all:**
  - the candidate;
  - the same encoder untrained and frozen, 32 s of context;
  - raw learning with 32 s given directly (from step 1);
  - the numbers alone (from step 1);
  - the plain rate;
  - beside it, not as the candidate: the encoder trained by the labels (the readout's gradient in, no predictor).

### Disk

- **Memory runs.** A memory run with a rebuilt replay never reads its stored history. So it saves only:
  - the current memory, in full precision, which is enough to resume exactly;
  - minutes 30 to 60 of the history, at half precision, for the read-backs.
- **Expected:** about 0.25 GB for try 1 and 0.23 GB for try 2, against the 0.7 GB left. Nothing is deleted.

**Which forecast carries try 1's mark (fixed 02:45, before scoring).** It is the carried memory's forecast, as in repair (a). The forecast from the memory rebuilt over the last 64 s is reported beside it, for information only. The scorer reads only finished runs: a run without a complete forecast file is not scored.

### Try 2 at full width (fixed 03:02, before these runs; this replaces the width cut above)

- **Width:** 256 for the encoder and predictor, and a latent of 128, as in stage one. Context stays at 32 s.
- **Nothing is saved for resuming.** Each job runs a group of streams from the first second to the last in one process, then keeps only:
  - the forecasts, the seeds and the rates;
  - the hash of the code;
  - the final weights, without optimiser moments, for the two streams named here for the read-back: vancouver and san-diego. These were picked before the run, as the two with the most waits.
- **Time decides the rates.**
  - One stream with four rates ran at about 47 ms per watched second. Each further start added about 1.2 ms, as measured on 5 streams.
  - With four rates, a job fits under four minutes only with two streams in it. That makes 30 jobs, about 100 minutes of the heavy lane before any waits.
  - So every learner here runs three rates: 1e-4, 3e-4 and 1e-3. That is 3 streams per job and 7 jobs per learner.
  - The opponents are taken at the same three rates: raw learning with 32 s given, the numbers alone, and the untrained frozen encoder.
  - 3e-3 is the one dropped. In step 2 it was never the best rate for raw learning with 32 s or for the numbers alone.
- **Order:** the candidate, then the untrained frozen encoder, then the encoder trained by the labels.
- **The small version** (width 32, latent 32) is reported beside these, as the small version. It decides nothing.

## Try 1 results: the chrono start does not pass (runs 02:32 to 03:10)

**The marks.** Try 1 had to come within 0.01 of raw learning with 32 s given directly. It does not. It does not beat the plain rate, the numbers alone or its own untrained start either.

**Brier on the 19 streams, minutes 30 to 60, carried memory (rebuilt over the last 64 s beside it):**

| Readout rate | Memory 1e-4 | Memory 3e-4 | Memory 1e-3 | Memory 3e-3 |
|---|---|---|---|---|
| 3e-4 | 0.2163 (0.2141) | 0.2231 (0.2156) | 0.2150 (0.2120) | 0.2575 (0.2618) |
| 1e-3 | 0.2191 (0.2193) | 0.2127 (0.2117) | **0.2086** (0.2111) | 0.2622 (0.2656) |

- **The untrained memory with the same start:** 0.2106 at a readout rate of 1e-4. The other rates give 0.2208 (3e-4), 0.2551 (1e-3) and 0.2784 (3e-3).
- **The best pair (readout 1e-3, memory 1e-3) against each opponent,** each at its best rate. The interval is the 95% bootstrap over streams, and positive means the try is better:

  | Opponent | Difference [95% interval] |
  |---|---|
  | Raw learning with 32 s given directly | −0.0814 [−0.1014, −0.0591] |
  | The numbers alone | +0.0073 [−0.0223, +0.0359] |
  | The plain rate | +0.0052 [−0.0281, +0.0381] |
  | The same memory, untrained | +0.0020 [−0.0264, +0.0293] |

- **It is worse than repair (a)'s 0.1971.** As ordered, watching alone is not tried on it.
- **Found after looking at the data (in the recount): the gain grows with the number of waits.**
  - Against its untrained start, the best pair gains +0.043 [+0.020, +0.066] on the 10 streams with 60 waits or more. It loses −0.043 [−0.075, −0.013] on the other 9.
  - Repair (a)'s memory against the plain-start untrained memory: +0.074 [+0.053, +0.096] on the busiest 10, and −0.043 [−0.072, −0.014] on the other 9.
  - So "did not learn the count" hides a split: these memories gained over their untrained start only where waits were many.

**What the memory holds.** These figures come from the repo's read-back (`scripts/live_memory_checks.py --readback`):
- the share kept per second, on the asked moments, with real inputs;
- the median R² of seconds closed, read back from the carried memory: fitted before minute 45, tested after.

| Memory | Kept per second | R², all | R², 10 s or more |
|---|---|---|---|
| Plain start, untrained | 0.50 | −0.12 | −0.65 |
| Plain start, labels (readout 1e-3, memory 3e-4) | 0.56 | 0.50 | 0.10 |
| Plain start, labels (readout 3e-4, memory 3e-4) | 0.54 | 0.57 | 0.01 |
| Chrono start, untrained | 0.90 | 0.05 | −0.40 |
| Chrono start, labels (readout 1e-3, memory 3e-4) | 0.86 | 0.39 | −0.50 |
| Chrono start, labels, best pair (readout 1e-3, memory 1e-3) | 0.81 | −0.19 | −1.24 |
| Chrono start, labels (readout 3e-4, memory 1e-3) | 0.74 | −0.06 | −0.98 |
| Chrono start, labels (readout 1e-3, memory 3e-3) | 0.67 | −0.94 | −2.61 |

- **The start did what it was meant to.** On real frames the untrained chrono memory keeps 0.90 of itself per second, against 0.50 for the plain start.
- **Training keeps most of that,** at 0.67 to 0.86.
- **The longer memory does not hold the count in a form a straight readout can use.** The best label-trained pair reads the count back worse than the plain start does: −1.24 against 0.10 for counts of 10 s or more.
- **So forgetting was not the whole cause.** A memory that keeps 0.8 per second still does not learn the count from the labels over this hour.
- **One caveat on the read-back:** the trained memories keep changing while they learn, between the fitting half and the test half. That lowers every trained memory's R², most of all at the higher memory rates.
- **Repair (a)'s figures checked by the repo script.**
  - It gives the same kept shares (0.558 and 0.498) and the same R² for counts of 10 s or more (0.10 and −0.65).
  - Its R² over all moments is 0.50, not 0.52, and 0.35 for step 2's run with the gradient let in, not 0.37. Those scratch figures capped the count at 31 and needed 50 moments on each side. The 0.57 for the other pair is unchanged.
  - Every row of the table above is in `data/live-02/readback.json`, written by a single call.

**Changes to try 2's runs (fixed 03:47, before the runs they touch; no result of try 2 has been read).**
- **Two groups of the candidate ran out of time.** Groups 3 and 4 (3 streams each) reached second 3,558, then stopped at the four-minute limit, and nothing of them was kept.
  - **Correction at 03:58.** Splitting would not help. The two-stream group 5 took as long as the three-stream groups (57.6 ms a second), because the time per second is almost all fixed cost.
  - So a job that runs out of time now saves its state in a temporary folder and goes on in the next job. As ordered, that state is deleted once its forecasts are written.
  - Groups 3 and 4 are run again whole.
  - The grouping does not change any start's forecasts: each start has its own seeds, draws and weights.
  - Resuming is exact for the latent learner with a decoder, at 1 s of context and without decoding the present (`test_a_run_cut_into_pieces_and_resumed_equals_one_uncut_run`). It was used only for group 4, at second 3,007.
  - The learner's code did not change across the groups: `git diff 4b0e9e6 HEAD -- src/world/live_learner.py src/world/live_streams.py` is empty.
- **The untrained frozen encoder runs without training its predictor.** That predictor cannot reach the frozen readout. A test (`test_the_frozen_encoder_readout_is_the_same_with_or_without_training_its_predictor`) shows the readout's forecasts are the same either way.
- **Bigger groups where the work is lighter.** The frozen encoder and the encoder trained by the labels need much less work per second, so each runs in 2 groups instead of 7.
- **The scorer** takes a learner only when its groups cover every kept stream at every rate exactly once.

## Try 2 results: the JEPA encoder of 32 s does not pass (runs 03:02 to 04:33)

**The marks.**
- **"It learned by watching" fails.** The candidate beats the plain rate and the numbers alone, but the same encoder left untrained beats it.
- **"Worth using" fails** by 0.07.

**Brier on the 19 streams, minutes 30 to 60 (width 256, latent 128, 32 s of context):**

| Learner | 1e-4 | 3e-4 | 1e-3 |
|---|---|---|---|
| JEPA candidate (encoder, future latents, SIGReg; readout gradient stopped) | **0.2006** | 0.2187 | 0.2336 |
| The same encoder, untrained and frozen | 0.1982 | **0.1870** | 0.1916 |
| Encoder trained by the labels (beside, not the candidate) | **0.1486** | 0.1522 | 0.1911 |
| Raw learning with 32 s given directly (step 2) | **0.1272** | 0.1340 | 0.1475 |
| The numbers alone (step 2) | **0.2159** | 0.2385 | 0.2791 |
| The plain rate | 0.2138 | | |

**Each learner at its best of the three rates.** The interval is the 95% bootstrap over streams, and positive means the first learner is better:

| | Difference [95% interval] |
|---|---|
| Candidate against the plain rate | +0.0132 [+0.0005, +0.0264] |
| Candidate against the numbers alone | +0.0152 [+0.0064, +0.0247] |
| Candidate against the same encoder untrained | −0.0136 [−0.0253, −0.0004] |
| Candidate against 32 s given directly | −0.0734 [−0.0963, −0.0486] |
| Labels-trained encoder against 32 s given directly | −0.0213 [−0.0292, −0.0133] |
| Labels-trained encoder against the untrained encoder | +0.0384 [+0.0115, +0.0634] |

- **At matched rates, the candidate is level with the untrained encoder only at 1e-4:** −0.0024 [−0.0173, +0.0134]. At 3e-4 it is −0.0316, and at 1e-3 it is −0.0420.
- **Correction after the recount: level or behind, depending on the rate.**
  - With each learner's rate picked on minutes 1 to 30, both take 1e-4, and the difference is −0.002 [−0.017, +0.013].
  - At the best rates on minutes 30 to 60, it is −0.0136 [−0.0253, −0.0004]. Dropping any one of 12 streams makes that interval touch zero.
  - The mark fails either way, since it needs an interval above zero.
- **The watched latents are about 15 times larger than the untrained ones.** On the two streams with kept weights, the spread is 0.96 to 1.05 against 0.055 to 0.069. Nothing rescales the latent for the readout, so the test may have handicapped the candidate.
- **What this does and does not show.**
  - In the candidate one rate drives both the encoder and the readout. So its best rate is also the one where the encoder moved least.
  - The frozen opponent's readout took its own best rate (3e-4).
  - So "watching taught the encoder the wrong thing" is not separated from "the readout chased an encoder that kept moving". That shared rate is the limit of try 2; try 1 had separate rates.
- **Even trained straight on the labels, the encoder ends 0.021 behind the raw readout of the same 32 s.** Why was not measured.
- **The best rates are at the edge of the grid.** The candidate, the labels-trained encoder, raw learning with 32 s and the numbers alone are all best at 1e-4, the lowest rate run.
- **The small version** (width 32, latent 32) reached 0.2069 at 1e-4, against 32 s given directly −0.0797 [−0.1074, −0.0497]. It decides nothing.

**The read-back of the latents does not work.**
- **What was read back:** seconds closed and pace, from the final weights of vancouver and san-diego (`scripts/live_memory_checks.py --latent`).
- **It fails its own baseline.**
  - Read back from the 32 s window itself, seconds closed gives R² −1.35 and −9.27 when fitted before minute 45 and tested after.
  - The 128-number latents fail as badly, down to −70 for the pace.
  - The cause is not established.
- **So it is not evidence either way.** For the record, the frozen and labels-trained latents read the count better than the candidate's (san-diego 0.38 and 0.74, against −0.51), and every latent reads the pace badly.

**Disk.**
- `data/live-02` is 2,852 MB by `du` (MiB), under 3 GB in the units used throughout.
- A full-width learner keeps 24 to 28 MB. Its temporary state was deleted once its forecasts were written.
- Nothing older was deleted.

**Time per watched second at full width:**

| Learner | ms per second |
|---|---|
| Candidate (6 or 9 starts) | 54 to 70 |
| Frozen encoder (27 or 30 starts) | 15 to 18 |
| Labels-trained encoder | 38 to 44 |

**Verdict: neither try passes.** As ordered, no further variants. The one-page summary is in `docs/live-latent-summary.md`. Raw learning with 32 s given directly stays this study's working answer among learners without a hand-made key. It is not on the page, which has no crossing learner. The hand-made table below beats it.

## After the recount: a live count table beats every learner (2026-12-17)

**The recount.** An independent reviewer, an AI agent with no part in the runs, read only this worktree. This was before the gate of the next version and before the running ridge. It reproduced every label (0 of 16,066 asked moments differ), every score and every interval, and found no leak.

**The opponent the plan named and no run included.** The plan ("the rate given how long the crossing has been closed") named it; it was never run.
- **What it is:** a live table of the share that opened, keyed by whether the crossing is signalised and by the seconds closed (0 to 32).
- **How it learns:** under the learners' rule, a moment enters at t + 8.
- **How it forecasts:** the count of openings for the key plus one draw at the running overall rate, divided by the moments for the key plus one.
- **It is hand-made.** Its key was chosen knowing the answer: that the past matters through the seconds closed.
- **My own run** (`scripts/live_events.py --step table`, `count_table` in `src/world/live_tuning.py`, tested) reproduces the recount to the fourth digit.

| | Brier or difference [95% interval] |
|---|---|
| Live table (weight 1) | **0.0435**; per stream 0.013 to 0.119 |
| Table against raw learning with 32 s given directly | +0.0837 [+0.0650, +0.1037], better on 19 of 19 streams |
| Table against the oracle readout (now plus the exact count) | +0.0827 [+0.0647, +0.1014] |

- The recount also tried weights 0.5 and 4, which give 0.0430 and 0.0492.
- **32 s against 1 s at the step 2 rates:** +0.089 [+0.061, +0.114] (0.127 against 0.216), on 16 of 19 streams. The +0.10 on 18 of 19 in step 1 compares 0.134 with 0.239.

**Why the readout wins only half.** Signalised moments in minutes 30 to 60, over the 19 streams:

| Seconds closed | Moments | Share opened | Oracle readout's forecast | Table's forecast |
|---|---|---|---|---|
| 10 | 669 | 0.02 | 0.10 | 0.04 |
| 13 | 690 | 0.03 | 0.20 | 0.05 |
| 15 | 709 | 0.08 | 0.34 | 0.09 |
| 17 | 717 | 0.08 | 0.52 | 0.09 |
| 18 | 744 | 1.00 | 0.61 | 0.98 |
| 20 | 713 | 1.00 | 0.78 | 0.99 |
| 22 | 701 | 1.00 | 0.88 | 0.99 |

- **The truth is a step between 17 and 18 s. The readout has learned a ramp.**
- **Where the step lies differs by city.** Seven cities have 23 s closed runs that rarely open at their longest.
- **The readout is the shared part.** It is a small network over inputs scaled by their running spread, trained live with Adam at 1e-4 to 3e-3.
  - With the count as one scaled number among 97, a step at one value needs large weights, and small live steps reach those slowly.
  - Raw learning with 32 s points the same way. On the 1,528 older moments the recount checked, its saved live forecasts score 0.059, and its final weights score 0.012. Those moments were in its training pool, so part of that gap is fit, not speed.

## The next version: details fixed before its runs (2026-12-17, 05:33)

The plan is `docs/live-next-plan.md` (ac5c523, accepted unchanged). These details settle what it left open:
- **Fresh streams.**
  - Episode 31 of the 19 kept cities, and episode 1 of Dubai, Istanbul and London, recorded into `data/motion-02`.
  - The simulator digest is still 335eea91, so the collection settings match. Each recording took about 8 s.
- **The waits rule decides the streams before any learner runs.** A stream is kept with at least 10 waits in minutes 30 to 60.
- **The read-back streams are named by rule:** the two kept streams with the most waits, ties by name.
- **Rates are picked on seconds 60 to 1,799 by the same Brier score.**
  - A tie goes to the lower rate: the lower encoder rate first, then the lower readout rate.
  - Every learner is scored on minutes 30 to 60 with its picked rate.
- **The gate, before any encoder runs.**
  - The learner is the oracle: 1 s plus the seconds-closed count, the new readout, its readout rate picked early.
  - It passes if its mean Brier on minutes 30 to 60 is at most 0.01 above the table's. The interval of the difference is reported beside.
  - If it fails, the version stops there.
- **Beside the candidate's 12 pairs:** what it gets with its encoder rate fixed at 1e-4 (4 pairs).
- **Jobs.**
  - Groups of streams: the oracle in 1, the numbers alone in 1, 32 s given directly in 4, the twin in 2 and the candidate in 11.
  - A job that runs out of time keeps its state in a temporary folder and goes on in the next job. That state is deleted once its forecasts are written.
  - `data/live-03` stays under 10^9 bytes.
  - Before each job, the free disk is checked: under 10 GB, everything stops.
  - Jobs are spaced 90 s apart, with one seed.
- **Code:** `scripts/live_fresh.py`. The new learner options are tested in `tests/unit/test_live_learner.py`: separate readout rates, latent scaling and tents.

## The next version: the gate fails, so the version stops (2026-12-17)

- **Streams.** 17 of the 22 fresh streams pass the waits rule.
  - Left out: hong-kong-31 (2 waits) and las-vegas-31 (0).
  - Dubai, Istanbul and London have no waits at all, so every kept stream is episode 31 of a city seen before.
  - The read-back streams are san-diego-31 and vancouver-31.
- **The gate on the 17 fresh streams, minutes 30 to 60:**

  | Learner | Brier |
  |---|---|
  | Oracle (1 s plus the count, new readout, rate 3e-4 picked on minutes 1 to 30) | 0.1205 |
  | Table | 0.0488 |
  | Plain rate | 0.2201 |

  - Oracle against the table: −0.0717 [−0.0911, −0.0546]. The gate needed −0.01 at worst, so it fails.
- **Why the tents did not help: they cannot see the step.**
  - The count is scaled by its running spread over all moments, most of which have no closed crossing.
  - At second 1,800, counts of 17 and 18 sit at a median of 3.40 and 3.62 spreads, past the last tent at +3. On 9 of 17 streams, 17 is already past it, so 17 and 18 look the same to the tents. On the rest they fall within one tent width of each other.
  - So this readout cannot make the step at 17 to 18 s on most streams. That was a design error in the plan's "tents on −3 to +3".
- **As ordered, nothing further runs:** no encoder, no second readout. `data/live-03` holds 158 MB plus the oracle's results.

## A second readout: three designs named before any run (2026-12-17)

**The terms.**
- The choice is made on `data/live-02` only, with the oracle and the table only. No encoder, twin or latent is looked at while choosing.
- **The gate is the same:** the oracle within 0.01 of the table on minutes 30 to 60, with rates picked on minutes 1 to 30.
- **Each design is the same for every input and every learner.** It is causal, and it is added beside the present small network in place of the old tents.
- Each input is first placed on its own running range, u = (x − running smallest) / (running largest − running smallest), clamped to 0 to 1. The running smallest and largest cover every value seen so far, in the units the readout receives, so the encoding spans the range each input really takes.
- **32 units cover the range.** For the count (0 to 32) that is one unit per second, fine enough for a step between neighbouring seconds.

**The three designs, simplest first:**
1. **Thermometer.** 32 units, each 1 where u is past its threshold (k − 0.5)/32, and 0 otherwise.
   - From thermometer, or unary, encoding of numbers (Buckman, Roy, Raffel and Goodfellow, ICLR 2018).
   - A linear weight on one unit is a step at that threshold.
2. **Range tents.** 33 piecewise-linear tents with centres k/32, each falling to 0 at its neighbours.
   - From the piecewise-linear encoding of numerical features (Gorishniy, Rubachev and Babenko, NeurIPS 2022), and linear-spline bases in additive models (Hastie and Tibshirani).
   - At whole seconds each tent is one second's own weight.
3. **Fourier features.** sin(πku) and cos(πku) for k = 1 to 16.
   - From Fourier features for learning high-frequency functions (Tancik et al., NeurIPS 2020) and the periodic embeddings in Gorishniy et al. 2022.

**What decides.**
- **If several pass,** the first passing design in this order is taken.
- **If none passes,** the line ends, with two paragraphs on why.
- **Before any encoder runs, a check that the readout does not drown in many inputs.**
  - On `data/live-02`, raw learning with 32 s given directly and the chosen readout must not be worse than with the old readout by more than 0.01, with its interval.
  - Both take their rates on minutes 1 to 30. The old readout's runs are the existing ones at the four rates.
- **Where the runs go:** `data/live-03/choice/`. `data/live-02` is only read.

## The second readout: none of the three passes, so the line ends (2026-12-17)

**How it was chosen.**
- The three designs named above (thermometer, range tents, Fourier features) were each given to the oracle on the 19 kept streams of `data/live-02`.
- Each oracle ran the four readout rates, picked on minutes 1 to 30, and was scored on minutes 30 to 60 against the table.
- No encoder, twin or latent was run or looked at.
- The numbers are in `data/live-03/choice-score.json` and `data/live-03/choice-curve.json`, from `scripts/live_fresh.py --step choice-score` and `--step choice-curve`.

**The table scores 0.0435. The gate needs the oracle within 0.01 of it.**

| Oracle readout | Rate picked | Brier, minutes 30–60 | Against the table, 95% interval | Passes |
|---|---|---|---|---|
| Old: no encoding (for reference) | 3e-4 | 0.1262 | −0.0827 [−0.1014, −0.0647] | no |
| Thermometer, 32 units | 3e-4 | 0.0981 | −0.0546 [−0.0702, −0.0396] | no |
| Range tents, 33 units | 3e-4 | 0.1100 | −0.0664 [−0.0835, −0.0496] | no |
| Fourier, 16 frequencies | 3e-4 | 0.0938 | −0.0503 [−0.0681, −0.0332] | no |

- **Late Brier at the other rates** (1e-4, 1e-3, 3e-3):
  - thermometer 0.1109, 0.1004, 0.1218;
  - range tents 0.1337, 0.1050, 0.1064;
  - Fourier 0.1110, 0.0991, 0.1645.
  - So no rate brings any design near the table.
- **Not run:**
  - **The check that the readout does not drown in many inputs.** It was there to clear the way for the encoder, and no encoder runs now.
  - **The gate on the fresh streams of `data/live-03`,** and so the twin, the 32 s window, the numbers alone and the candidate.

**Where the gap sits.**
- The oracle's Brier gap to the table is split by the count at each scored moment. Each stream's share is its summed difference over its scored moments, and the shares add up to the gap.
- The truth at signalised crossings is 0.02 to 0.08 for counts 10 to 17, and 1.00 from 18 on.

| Oracle readout | Counts 1–16 | Counts 17–18 | Counts 19–22 | Unsignalised | Forecast at 17 s / 18 s |
|---|---|---|---|---|---|
| Old: no encoding | 0.0348 | 0.0188 | 0.0136 | 0.0156 | 0.52 / 0.61 |
| Thermometer | 0.0233 | 0.0169 | 0.0070 | 0.0074 | 0.49 / 0.64 |
| Range tents | 0.0311 | 0.0133 | 0.0105 | 0.0116 | 0.42 / 0.70 |
| Fourier | 0.0290 | 0.0065 | 0.0059 | 0.0089 | 0.24 / 0.83 |
| Table (for reference) | | | | | 0.09 / 0.98 |

- **The gap by quarter hour.** Each quarter is scored on its own moments; the first two quarters lie in the window the rates were picked on.

  | Oracle readout | 1–15 | 15–30 | 30–45 | 45–60 |
  |---|---|---|---|---|
  | Old: no encoding | 0.086 | 0.134 | 0.090 | 0.077 |
  | Fourier | 0.098 | 0.110 | 0.054 | 0.047 |

- **Labelled moments.** In minutes 1 to 30, each stream sees a median of 39 to 41 labelled moments at a signalised crossing at each count from 15 to 20, with a range of 2 to 77.

**Why a readout that learns live does not make that step here.**

The encodings did what they were built for: they let the readout place a step between two neighbouring seconds. With Fourier features, the oracle's forecast goes from 0.24 at 17 s to 0.83 at 18 s, where the old readout went from 0.52 to 0.61. The gap at counts 17 and 18 fell from 0.0188 to 0.0065. But the step was never the largest part of the gap. Even for the old readout, counts 1 to 16 carried more (0.0348). They carry the largest part with every encoding: 43% with the thermometer, 47% with range tents and 58% with Fourier. Everything outside counts 17 and 18 carries 69% to 87%. At counts 10 to 16 the truth is flat and low, 0.02 to 0.08, and the table gives 0.04 to 0.09; the Fourier oracle gives 0.11 to 0.24. Unsignalised crossings add 0.007 to 0.012. So the readout's error is spread over the whole range of the count, not held at one second. Changing how the count is encoded moved the error but did not remove it.

What the runs show about why comes from the same forecasts at all four rates (`by_rate` in `choice-curve.json`). A higher rate makes the step sharper and brings the average forecast at low counts towards the truth. From 1e-4 to 3e-3, Fourier's forecast at 18 s goes 0.70, 0.83, 0.88 and 0.87, and at count 12 it goes 0.24, 0.15, 0.11 and 0.09, where the truth is 0.03. But the gap at counts 1 to 16 does not fall with it (Fourier 0.036, 0.029, 0.032, 0.069; thermometer 0.028, 0.023, 0.025, 0.028), and the gap at unsignalised crossings grows (Fourier 0.009 to 0.015). So at counts 1 to 16 the error lies less in the average forecast than in how the forecasts scatter around it, between moments or between streams. None of the four rates sharpens the step without that scatter. The count's own range is not the cause in the scored window. Its running largest value stops rising by second 338 on the median stream and by second 1,267 on every stream, at 22 or 23, so no count is moved onto other units in minutes 30 to 60. The table, by contrast, gives every moment at a count the same forecast: the share seen so far at that count, from a median of about 40 labelled moments per count in minutes 1 to 30. An earlier probe that read the count as 32 switches reached 0.022 and 0.037 on San Diego and Vancouver. But it was a ridge fit with hindsight over five blocks of the whole hour, not a live learner. On those two streams the Fourier oracle scores 0.029 and 0.069. These runs do not show that no readout could ever close the gap. They show that this one does not within the hour at any of the four rates, staying at least 0.05 behind the table, and the gate measures that hour. By the terms set for it, the line ends here: no run on the fresh streams, and the candidate is not run.

**If the question is opened again, try this first:** a closed-form ridge readout, fitted on the go as the page fits its regression for delivery time and energy.
- **Why:** it is the readout that works on the page. The hindsight ridge probe that read the count as 32 switches reached 0.022 and 0.037 on San Diego and Vancouver.
- **It was not tried here.** The terms allowed three named designs, and this was not one of them.

## Making the data again

The data folders are not in the repository; `data/` is ignored.
- Every file in them comes from the commands below, run from the repository root.
- Steps with a `--budget` stop after that many seconds and resume where they stopped. Repeat each call until it reports nothing missing or `done`.
- The runs here were made on one Apple machine. Whether other hardware gives the same last digits was not checked.

**Recordings: `data/motion-02`, about 620 MB.**
- **Which simulator.** The recordings come from the simulator whose digest, `335eea91…`, is kept in `data/motion-02/collection.json`. That is the simulator at commit `64d0779`, this branch just before main was merged into it. The digest covers only the simulator's `.js` files: `trip_record.js`, `city_file.js` and what they import.
- **What the digest does not cover.** The collector also reads `assets/models/manifest.json` and `assets/models/delivery_rover.json`. They are built locally with Blender and are git-ignored; `assets/MODELS.md` gives the build command. They are not checked against the recordings.
- **Why that commit.** Main's later changes to the simulator give the digest `44f15697…` and different recordings. Record at `64d0779`, for example in a separate worktree. The collector refuses to add to a folder whose `collection.json` names another simulator or other settings.
- **The commands,** each with the same settings written out:
  - `node scripts/collect_trips.js --out data/motion-02 --machine rover --seconds 3600 --machines 4 --explore 0.3 --sense 1 --drain 1800 --moves 0.3 --budget 200 --seeds 1:30 --cities amsterdam,bangkok,barcelona,beijing,berlin,boston,chicago-downtown,hong-kong,kyiv,las-vegas,los-angeles,mexico-city,miami,moscow,mumbai,munich,new-york,paris,rome,san-diego,san-francisco,san-jose,sao-paulo,seattle,seoul,shanghai,singapore,sydney,tokyo,toronto,vancouver,washington`
  - `node scripts/collect_trips.js --out data/motion-02 --machine rover --seconds 3600 --machines 4 --explore 0.3 --sense 1 --drain 1800 --moves 0.3 --budget 200 --seeds 1:10 --cities cairo`
  - `node scripts/collect_trips.js --out data/motion-02 --machine rover --seconds 3600 --machines 4 --explore 0.3 --sense 1 --drain 1800 --moves 0.3 --budget 200 --seeds 31:31 --cities amsterdam,bangkok,barcelona,berlin,chicago-downtown,hong-kong,las-vegas,los-angeles,miami,new-york,rome,san-diego,san-francisco,san-jose,seattle,shanghai,toronto,vancouver,washington`
  - `node scripts/collect_trips.js --out data/motion-02 --machine rover --seconds 3600 --machines 4 --explore 0.3 --sense 1 --drain 1800 --moves 0.3 --budget 200 --seeds 1:1 --cities dubai,istanbul,london`

**Stage one: `data/live-01`, about 2.8 GB.**
- All steps are `python -m scripts.live_stage_one --step …`. Build the streams with `--step streams`.
- Then run `--step run` once for each run named in the stage-one sections above: `tune1-c1`, `tune1-c4`, `tune2`, `tune3-raw`, `tune3-frozen`, `held-cold-i`, `held-cold-ii`, `held-frozen`, `held-frozen-r1e-3` and `held-raw`.
- Score them with `--step tune-score` and `--step score`.
- The cause runs come from `python -m scripts.live_causes`.

**The crossing question: `data/live-02`, about 2.85 GB.** It reads the streams of `data/live-01` where they exist and builds the rest. All steps are `python -m scripts.live_events --step …`:
1. **Streams:** `streams`, then `closed`.
2. **Step one:**
   - `run --event stop_8` and `run --event opens_5`, each with `--context 1`, `4` and `32`;
   - `lower --context 1` and `lower --context 32`;
   - then `score`, which writes `step-one.json`.
3. **Step two:** `memory --variant candidate`, `untrained` and `through`, then `score-two`, which writes `step-two.json`.
4. **The checks:**
   - `oracle`;
   - `labels --readout-rate 3e-4` and `1e-3`;
   - `python -m scripts.live_memory_checks`;
   - then `score-checks`, which writes `checks.json`.
5. **The two tries:**
   - `chrono --readout-rate 3e-4` and `1e-3`, and `chrono-untrained`;
   - `jepa --jepa candidate`;
   - `jepa-full --jepa candidate`, `frozen` and `labels`, by `--group` and `--groups`;
   - then `score-tries`, which writes `tries.json`.
6. **Read-backs:** `python -m scripts.live_memory_checks --readback run=rate …` and `--latent …`.
7. **The table:** `table`, which writes `table.json`.

**The next version: `data/live-03`, about 175 MB.** All steps are `python -m scripts.live_fresh --step …`:
1. `streams`, then `kept`.
2. `run --variant oracle`, then `score`. This is the failed gate with tents at ±3 spreads.
3. For the second readout:
   - `choice --learner oracle --design thermometer`, then `tents`, then `fourier`;
   - then `choice-score` and `choice-curve`.
4. For the running ridge: `python -m scripts.live_ridge --step run --learner count` and `--learner raw32`, each by `--group` and `--groups`, then `--step score`, which writes `ridge-score.json`.

## After the reopening: the page's running ridge as readout, settings named before the run (2026-12-17)

**What is run.** On `data/live-02`, with no encoder, the page's own learner (`fitWindow`, `learnBank` and `predictBank` in `scripts/live_learner.js`) serves as the readout. It is ported to Python in `src/world/running_ridge.py`, and a test checks the port against the JavaScript on the same lessons. It gets two inputs:
- **The count by signal:** the closed count split into its distinct values, separately at signalised and unsignalised crossings. These are 66 switches, one for each pair of signal and second closed (0 to 32).
  - A switch that has never been on is constant, and the page's learner drops constant inputs. So this equals splitting on the running distinct values.
  - It is set against the table.
- **32 s given directly:** the 32 frames of 96 numbers, as raw learning with context 32 reads them. It is set against raw learning live with 32 s, rate picked on minutes 1 to 30, beside the 0.127 reported before.

**The window: the page's own, unchanged, the same for every learner, including any encoder later.**
- **Windows.** The bank keeps the last 300 lessons and fits the last 300, 100 and 30.
- **Ridge strength.** Each fit picks its strength from 0.01, 1 and 100 times the number of varying inputs, by its leave-one-out error.
- **Combining.** The three fits' forecasts are combined with weights of one over each fit's mean squared miss on its last 40 lessons.
- **Why this one.** In the page the learner reads a hidden state that stands still. Here an encoder would move under it, so it must forget, and the page's learner already does: a window counted in lessons forgets as fast as lessons arrive, and the weights by recent misses shift towards whichever window follows the drift.
- **What it costs this check.** With about 2,000 asked moments per stream per hour, 300 lessons cover roughly the last ten minutes. So the ridge sees fewer moments at each count than the table, which keeps every moment.

**Fitted to the stream, before the run:**
- **Lessons.** A lesson is an asked moment of the crossing question. It joins the bank 8 s after its moment, like every learner here.
- **Refitting.** The page refits after each lesson; here the fits are redone once per second, after that second's lessons. A second's lessons are scored for the combining weights against the fits from before that second.
- **Forecasts** are clipped to 0 to 1. Before the first lesson there is no forecast.
- **Scoring is unchanged:** Brier on minutes 30 to 60, the mean per stream, with 95% intervals over the 19 streams.
- **Status.** This is a check for the size of the next plan, not a gate.

## The running ridge: results (2026-12-17)

These are the 19 kept streams of `data/live-02`, scored on minutes 30 to 60. The numbers are in `data/live-03/ridge-score.json`, from `scripts/live_ridge.py --step run` and `--step score`.

| Readout | Brier | Against | Difference, 95% interval |
|---|---|---|---|
| Running ridge, count by signal | 0.0547 | the table, 0.0435 | −0.0111 [−0.0137, −0.0085] |
| Running ridge, 32 s given directly | 0.2373 | raw learning live with 32 s, 0.1272 (rate 1e-4, picked on minutes 1 to 30) | −0.1100 [−0.1396, −0.0778] |
| Plain rate, for reference | 0.2138 | | |

- **On the count, the ridge comes within 0.011 of the table, with no rate to pick.**
  - It makes the step: counts 17 and 18 cost it 0.0007 against the table.
  - The rest of its gap lies at counts 1 to 16 (0.0052) and at unsignalised crossings (0.0046), plus 0.0006 from 19 on.
  - None of its forecasts reaches the clip at 0 or 1.
  - Its window keeps only the last 300 lessons while the table keeps every moment. The window was not varied, so that is not shown to be the cause of the gap.
  - For comparison only, since the inputs differ: the network readouts given the count and the 96 numbers scored 0.094 to 0.126 on these streams.
- **On 32 s given directly, the ridge is worse than the plain rate.**
  - A third of its scored forecasts (33.2% of 15,895) end at 0 or 1 after clipping: its outputs leave the range of a chance.
  - Each window has 300 lessons or fewer against 3,072 inputs. Why the outputs leave the range was not measured.
- **For the size of the next plan.**
  - The page's ridge, unchanged, reads a coded count 0.011 behind the hand-made table, just outside the 0.01 mark.
  - It does not read 3,072 raw numbers through a 300-lesson window.
  - An encoder's 128 latents lie between these two widths, and this check does not say where the ridge lands on them.
