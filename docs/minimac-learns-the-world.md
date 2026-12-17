# Letting MiniMac-13 learn the world live

**Status: design only, 2026-12-16. Nothing here has run, and no code was written for it.**

**The question.** MiniMac-13 reads a machine's moment as text, and Track A found that its hidden state is a worse input than the 21 numbers the text was written from. What is the smallest change that lets MiniMac's own state learn from what happens, live?

**Note added after stage one (2026-12-16, 23:40).** This note was written before stage one finished.
- Every option below uses the cold learner's loss. In stage one, an hour of that loss left a latent that, by a linear probe, holds no more about blocked than random weights do (`live-latent.md`).
- So the loss itself is in doubt, not only where it is applied. An option should not be run with this loss until the loss has been repaired on the small learner, where a run is cheap.
- Stage one also shows that learning can lose to not learning. So each option's test below now has a fourth opponent: MiniMac's state left unadapted, with the same live readout.

**How the options are judged.** Each option is judged by what it can learn from its first live step on. Anything that must be trained before the first step counts as a cost and is named.

## What Track A and the read-back say about the problem

- **MiniMac does read the numbers.** A linear read-out fitted on 2,000 varied training rows recovers every one of the 21 facts from its state, at R² 0.87 or above (`latent-few-labels.md`).
- **Some facts are held faintly.** From 300 varied rows, free space ahead reads back at 0.41, the nearest body's side offset at 0.53, people near at 0.68 and its distance ahead at 0.86. The random map of the same 21 numbers keeps them all at 0.97 or above. These are the facts that blocked depends on.
- **The state is wide where the facts are not.** Heads fitted on six minutes of labels swing wildly elsewhere. MiniMac's state varies in many directions those minutes do not pin down. This explanation is probable, not tested.
- So the idea that MiniMac reads the digits badly is only partly right. The facts get in, but four of them get in faintly, mixed with much else. A change can help in two places:
  - where the numbers enter, so the faint facts get in strongly;
  - where the state leaves, so what is already inside becomes easy to read.

## What is fixed for every option

- **The body stays as it is.** Its 16 layers, the 101 routed experts (7 in each of the first five layers and 6 in the others, one chosen for each token) and the router stay unchanged. Whatever is added is new weights, so the MoE stays.
- **Every option starts as today's MiniMac.** Whatever is added starts at zero output. At the first live step the state is exactly Track A's state, and it learns from there.
- **The loss** is the one the cold learner uses, applied to MiniMac's state h:
  - predict its own h for the next seconds from the h now and the pace;
  - SIGReg on h, so a learned h cannot collapse to a constant that is trivially easy to predict;
  - a decoder from the predicted h to the frame that will be sensed (objective (ii)), because predicting only in the latent let facts go in the frozen encoder settings.
  - The readout learns on h with its gradient stopped, as in the live plan.
- **The pace on the page.** A pass, one moment read as text through MiniMac on the page, takes 1 to 1.7 s. So the page cannot yet read all four machines every second, before any learning is added. Every cost below is in addition to the pass, and is given as a share of it.
- **The kernel.** The WebAssembly kernel exports one function: an 8-bit matrix times a float vector, forward only.
  - Any option that sends a gradient back through the body needs a second export, the transposed product, on the same 8-bit weights. The weights themselves do not change.
  - The new weights are small and stay in float.

## Option 1: the numbers as learned embeddings

**What it is.**
- Each of the 21 facts gets a learned vector of width 896, scaled by the fact's value (after running scaling), with a learned offset.
- The text stays as it is. Each vector is added to the embedding of the first token of that fact's digits. So the body reads both the digits and the learned vector.
- About 21 × 896 × 2 ≈ 38,000 new weights.

**What it learns.** How each number enters the body. This is aimed straight at the faint facts: free space, people near and the side offset can each get their own direction from the first layer on.

**A learning step on the page.**
- The gradient must travel back through all 16 layers to reach the embeddings. That costs about one more pass, without weight gradients: 1 to 1.7 s for each moment learned from.
- The live pass's activations can be kept for the moment it reads: about 36 MB for 62 tokens. But replaying older moments needs their own passes.
- So one moment a second at best, against the live plan's batch of 32.

**Before the first live step.** Nothing, as long as the vectors start at zero and are added to the digits.
- Replacing the digits outright would need training first, because the body has never seen such vectors. That is a cost and is not proposed.

**The one test.**
- Run live on the four held cities' streams by the stage-one rule, and score blocked at 3 s at 60 minutes, at 95%.
- Each learner's readout learns live on its own input:
  - MiniMac with embeddings;
  - raw learning live on the 21 numbers;
  - the random map of the 21 numbers;
  - MiniMac's state left unadapted, as the control.
- **Worth it if** MiniMac with embeddings beats the random map and the unadapted state, and is not worse than the 21 numbers. A diagnostic beside it: free space, people near and the side offset should read back from 300 varied rows of the learned h at close to the random map's 0.97.

## Option 2: a small adapter or one extra expert per layer, on the frozen body

**What it is.**
- Either a low-rank adapter on each layer's attention (rank 8 on the query and value projections: about 16 × 2 × 2 × 896 × 8 ≈ 460,000 weights), or one extra expert in every layer.
- **The extra expert must be shared, used by every token.** A new routed expert would almost never be chosen at first, and an expert that is never chosen never gets a gradient.
  - A shared expert with a hidden width of 256: 16 × 3 × 896 × 256 ≈ 11 million weights. That is 44 MB, plus 88 MB for Adam's two moments.
  - Its output projection starts at zero.

**What it learns.** How every layer turns the moment into a state: how the numbers enter, how they mix, and how the state leaves. It is the most expressive of the three.

**A learning step on the page.**
- The gradient travels back through all 16 layers, as in option 1, plus the adapter's own weight gradients. That is about 1.1 passes, 1.1 to 1.9 s for each moment learned from.
- Keeping the activations for replay has the same limit as option 1.

**Before the first live step.** Nothing, with the zero start. The shared expert is new weights, not a change to the routed ones, so the MoE stays.

**The one test.** The same as option 1, with the same four opponents, the unadapted state among them, and the same threshold.

## Option 3: only the last block learns

**What it is.**
- The first 15 layers stay frozen, and only the 16th learns.
- Training the whole block on the page would mean 60 million float weights (about 240 MB, plus 480 MB for Adam). So the trained part is low-rank instead: rank 8 on the block's four attention projections and on the three projections of each of its experts. That is about 700,000 weights.

**What it learns.** How the state leaves the body. It can make what the first 15 layers already hold easy to read. It cannot bring back what they dropped. The read-back from 2,000 rows suggests that most of each fact survives to the end (0.87 or above). But free space and people near have already lost part of it.

**A learning step on the page.**
- The gradient goes back through one block, about one sixteenth of a pass for each moment: 0.06 to 0.1 s.
- **Replay is possible.** The input to the last block for a past moment (62 × 896 numbers) can be kept from its live pass. That is 220 KB in float, or 55 KB in 8 bits. A pool of the last 1,024 moments takes 57 MB in 8 bits.
- A batch of 8 replayed moments costs about 0.5 to 0.8 s. A batch of 32 does not fit.

**Before the first live step.** Nothing. The adapter starts at zero, and the pool fills as the passes run.

**The one test.** The same as option 1, with the same four opponents, the unadapted state among them, and the same threshold.

## Side by side

| | Option 1: number embeddings | Option 2: adapter or shared expert | Option 3: last block |
|---|---|---|---|
| New weights | 38,000 | 460,000 (adapter) or 11 million (expert) | 700,000 |
| What learns | how numbers enter | every layer | how the state leaves |
| Aimed at the faint facts | directly | yes, among everything else | only if they survive 15 layers |
| A learning step, per moment | about 1 pass (1 to 1.7 s) | about 1.1 passes | about 1/16 pass (0.06 to 0.1 s) |
| Replay of past moments | needs a new pass each | needs a new pass each | from a kept pool, 57 MB |
| Batch per second on the page | 1, and only beside the live pass | 1, and only beside the live pass | about 8 |
| Trained before the first step | nothing (with the added, zero-start form) | nothing (zero start, shared expert) | nothing |
| New kernel export | transposed 8-bit product, through all 16 layers | transposed 8-bit product, through all 16 layers | transposed 8-bit product in one block only, or that block's weights kept in float (240 MB) |
| Cost of its offline test | every setting needs its own passes through the body, forward and back | the same as option 1 | the first 15 layers run once for every setting and are kept; each setting after that is cheap |

**The offline tests' size.** All three must first read every moment through the body once: 20 starts × 3,600 s × 4 machines is 288,000 passes. At about 190 million active weights for 62 tokens, that is roughly 7 × 10^15 multiply-adds: tens of minutes to a few hours on this Mac's GPU, depending on the speed it reaches.
- Options 1 and 2 pay this again for every setting tried, plus a backward pass for each moment they learn from.
- Option 3 pays it once.

## Recommendation

**Start with option 3, the last block with a low-rank adapter, and keep option 1 ready behind it.**
- **It is the only one that can learn the way the live plan learns.** It takes a batch of replayed moments every second on the page, beside the pass. Options 1 and 2 learn from one moment a second at most, and only by doubling the pass. That is the very cost that already keeps the page from reading every machine every second.
- **It needs nothing before the first step.** It needs the transposed product for one block only, or that block in float.
- **Its test is the cheapest to run,** because the first 15 layers can be run once and kept.
- **Its failure would teach us something.** If the last block cannot make MiniMac's state beat the random map, what the state lacks was lost before the last layer, in the reading of the numbers. That is what option 1 is aimed at.
- **But first, the loss.** By the note above, the loss should be repaired on the small learner before any option is run.
- **Then option 1, in its added form.** It is the most targeted fix for the faint facts, with the fewest new weights. But it pays a full pass for every moment it learns from, and it needs a new kernel export.
- **Option 2 last.** It costs what option 1 costs, with more weights and less aim.

**What would make the whole line not worth pursuing.** The stage-one cold learner starts from nothing and learns on the 96 sensed numbers. If cold beats raw learning live, and an adapted MiniMac cannot beat the random map, then a small learner that watches the numbers is the better world model. In that case, MiniMac's language knowledge adds nothing to this task.
