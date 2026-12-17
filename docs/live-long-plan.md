# A long life from zero (plan fixed 2026-12-17, before any run)

**Why again.** The crossing study ended twice on a check of the step after the encoder, so the last version was never measured. The earlier versions were, and came out level with their untrained copy or behind it. They also lacked what the published successes have:

| | Published | Here so far |
|---|---|---|
| Experience | LeWorldModel (arXiv 2603.19312): about 0.9 to 3.9 million frames per environment, 10 epochs, recorded beforehand | 14,400 frames in one hour, each used about 8 times |
| Own action | EB-JEPA (arXiv 2602.03604): 97% success, 1% without the loss that recovers the action from two latents | no such loss |
| SIGReg | LeWorldModel: prediction + 0.1 × SIGReg, no stop-gradient, 128 × 4 latents | 0.5 × prediction + 0.5 × SIGReg, 32 latents |

None of these papers starts from zero on one live stream. That part is our question, not a known result. Their inputs are pictures and their measure is planning, so nothing here is promised by them.

**Requirement, set by the owner:** it starts from nothing, learns from what it watches, and beats simple rules and an untrained copy.

## The run
- **One life** is 30 recorded hours of one city, one after the other: 432,000 frames. Weights, optimiser, scaling and replay go on from hour to hour. The 32 s window starts afresh with each hour, because each recorded hour builds its world anew.
- **Question, labels and the t + 8 rule** stay: does the crossing ahead open within 5 s.
- **Readout:** the page's running ridge, unchanged and the same for every learner. No gate in front of the encoder any more; the count through the same ridge is reported beside it (0.055 on `data/live-02`, table 0.044).

## Three versions, no more
All: encoder of 32 s, width 256, latent 128, scaled latents, predictor with the pace as action.
- **A:** as before. Only the hours are new.
- **B:** the published form: latent prediction + 0.1 × SIGReg on at least 512 latents, no stop-gradient, plus recovering the pace from two latents. No decoder.
- **C:** B with the decoder of the present, which helped here in tuning.

One learning rate each, named before the run. The loss that recovers the pace has weight 1, which is our choice.

## Beside them, on the same hours
The untrained copy of each; this second's numbers; 32 s given directly, through the ridge and through the small network; a running PCA of the 32 s to 128 numbers; the plain rate; the table by signal and seconds closed.

## Order
1. **Choosing:** 9 of the 19 kept cities. After 10 hours the best version by hours 5 to 10 goes on to 30 hours; the others stop and are reported.
2. **Confirming:** the other 10, that one version, once. Episode 3 is not scored, since earlier tuning saw it.
3. **The end:** Mumbai, Paris, São Paulo and Tokyo, once, and only if the marks are met in step 2.

## Marks, for hours 20 to 30, intervals over cities
- **It learned by watching:** better than its untrained copy, this second's numbers and the plain rate, all three intervals above zero.
- **Worth using:** also no more than 0.01 behind the best simple learner, the table included.
- **Reported whatever comes:** the curve by hour for every learner, the health of the latents, every stopped version.

If the first mark is missed while the curve still falls in the last ten hours, the finding is "not enough experience yet" and says how steep it is. If the curve is flat, the cause is elsewhere and the next step is the kind of input, a camera picture, where the published results are.
